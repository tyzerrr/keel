import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { load as loadYaml } from 'js-yaml';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

const presetsDir = dirname(fileURLToPath(import.meta.url));
const configPackageDir = resolve(presetsDir, '..');
const packagesDir = resolve(configPackageDir, '..');
const repoRoot = resolve(packagesDir, '..');

const WORKFLOW_FILE_PATTERN = /\.ya?ml$/;
const ACTION_FILE_PATTERN = /^action\.ya?ml$/;
const SHA_PINNED_USES_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\/[^\s@]+)?@[0-9a-f]{40}$/;
const LOCAL_USES_PATTERN =
  /^\.\/\.github\/(?:actions\/(?!\.\.?(?:\/|$))[^\s@/]+(?:\/(?!\.\.?(?:\/|$))[^\s@/]+)*\/?|workflows\/[^\s@/]+\.ya?ml)$/;
const DOCKER_PINNED_PATTERN = /^docker:\/\/[^\s@]+@sha256:[0-9a-f]{64}$/;
const CONTAINER_IMAGE_DIGEST_PATTERN = /^[^\s@$]+@sha256:[0-9a-f]{64}$/;
const GITHUB_EXPRESSION_BLOCK_PATTERN = /\$\{\{((?:'(?:[^']|'')*'|(?!\}\})[^'])*)\}\}/g;
const ALLOWED_RUN_EXPRESSION_PATTERNS: readonly RegExp[] = [
  /^matrix\.[a-z_][a-z0-9_-]*(?:\.[a-z_][a-z0-9_-]*)*$/i,
  /^runner\.(?:os|arch|name|temp|tool_cache|debug|environment)$/i,
  /^steps\.[a-z_][a-z0-9_-]*\.outputs\.[a-z_][a-z0-9_-]*$/i,
  /^needs\.[a-z_][a-z0-9_-]*\.(?:outputs\.[a-z_][a-z0-9_-]*|result)$/i,
  /^inputs\.[a-z_][a-z0-9_-]*$/i,
  /^vars\.[a-z_][a-z0-9_-]*$/i,
  /^github\.(?:sha|run_id|run_number|run_attempt|repository|repository_owner|repository_id|repository_owner_id|event_name|workflow|job|action|actor|actor_id|triggering_actor|retention_days)$/i,
  /^github\.event\.(?:number|pull_request\.number|issue\.number)$/i,
];
const VALID_SHA = '3d3c42e5aac5ba805825da76410c181273ba90b1';
const VALID_DOCKER_DIGEST =
  'sha256:6457d53fb065d6f250e1504b9bc42d5b6c65941d57532c072d929dd0628977d0';

const UnknownRecordSchema = z.record(z.string(), z.unknown());
const StringArraySchema = z.array(z.string());
const PermissionLevelSchema = z.enum(['none', 'read', 'write']);

type PermissionLevel = z.infer<typeof PermissionLevelSchema>;
type PermissionMap = Readonly<Record<string, PermissionLevel>>;
type ExtraWorkflowPermissionsTable = Readonly<Record<string, PermissionMap>>;

const PERMISSION_RANK: Readonly<Record<PermissionLevel, number>> = {
  none: 0,
  read: 1,
  write: 2,
};

const DEFAULT_WORKFLOW_PERMISSIONS: PermissionMap = {
  contents: 'read',
};

const EXTRA_WORKFLOW_PERMISSIONS: ExtraWorkflowPermissionsTable = {};

const formatPermissions = (permissions: PermissionMap): string =>
  `{ ${Object.entries(permissions)
    .map(([scope, level]) => `${scope}: ${level}`)
    .join(', ')} }`;

const resolveAllowedPermissions = (
  filePath: string,
  extraPermissions: ExtraWorkflowPermissionsTable,
): { readonly allowed: PermissionMap; readonly hasExtra: boolean } => {
  const workflowName = basename(filePath);
  const extra = Object.hasOwn(extraPermissions, workflowName)
    ? extraPermissions[workflowName]
    : undefined;
  const hasExtra = extra !== undefined && Object.keys(extra).length > 0;
  return {
    allowed: hasExtra ? { ...DEFAULT_WORKFLOW_PERMISSIONS, ...extra } : DEFAULT_WORKFLOW_PERMISSIONS,
    hasExtra,
  };
};

const findExceededPermissions = (
  declared: Readonly<Record<string, unknown>>,
  allowed: PermissionMap,
): readonly string[] =>
  Object.entries(declared).flatMap(([scope, rawLevel]) => {
    const parsedLevel = PermissionLevelSchema.safeParse(rawLevel);
    if (!parsedLevel.success) {
      return [`${scope}: ${String(rawLevel)}`];
    }
    const allowedLevel = Object.hasOwn(allowed, scope) ? allowed[scope] : undefined;
    if (
      allowedLevel === undefined ||
      PERMISSION_RANK[parsedLevel.data] > PERMISSION_RANK[allowedLevel]
    ) {
      return [`${scope}: ${parsedLevel.data}`];
    }
    return [];
  });

const checkUsesReference = (
  filePath: string,
  location: string,
  rawUses: unknown,
): readonly string[] => {
  if (typeof rawUses !== 'string') {
    return [
      `${filePath} (${location}): uses は文字列で指定し、外部 Action は 40 桁のコミット SHA で固定してください`,
    ];
  }
  const uses = rawUses.trim();
  if (uses.startsWith('./')) {
    return LOCAL_USES_PATTERN.test(uses)
      ? []
      : [
          `${filePath} (${location}): ${uses} は安全境界の検査対象外です。ローカル Action は ./.github/actions/<name>、再利用ワークフローは ./.github/workflows/<name>.yml に置いてください`,
        ];
  }
  if (uses.startsWith('docker://')) {
    if (DOCKER_PINNED_PATTERN.test(uses)) {
      return [];
    }
    return [
      `${filePath} (${location}): ${uses} はタグ指定ではなく @sha256:<64 桁のダイジェスト> で固定してください`,
    ];
  }
  if (SHA_PINNED_USES_PATTERN.test(uses)) {
    return [];
  }
  return [
    `${filePath} (${location}): ${uses} はタグやブランチではなく 40 桁のコミット SHA で固定してください`,
  ];
};

const findDisallowedExpressions = (script: string): readonly string[] => {
  const matches = [...script.matchAll(GITHUB_EXPRESSION_BLOCK_PATTERN)];
  return matches.flatMap((match) => {
    const rawExpression = (match[1] ?? '').trim();
    return ALLOWED_RUN_EXPRESSION_PATTERNS.some((pattern) => pattern.test(rawExpression))
      ? []
      : [rawExpression];
  });
};

const checkStepSecurity = (
  filePath: string,
  location: string,
  rawStep: unknown,
): readonly string[] => {
  const parsedStep = UnknownRecordSchema.safeParse(rawStep);
  if (!parsedStep.success) {
    return [`${filePath} (${location}): ステップ定義はオブジェクトで指定してください`];
  }
  const step = parsedStep.data;
  const stepName =
    typeof step['name'] === 'string' && step['name'].trim() !== ''
      ? ` (${step['name'].trim()})`
      : '';
  const stepLocation = `${location}${stepName}`;

  const runViolations =
    typeof step['run'] === 'string'
      ? findDisallowedExpressions(step['run']).map(
          (expression) =>
            `${filePath} (${stepLocation}): ${expression} を run に直接埋め込むとシェルとして実行されます。env に渡して "$NAME" で参照してください`,
        )
      : [];

  if (step['uses'] === undefined) {
    return runViolations;
  }

  const usesViolations = checkUsesReference(filePath, stepLocation, step['uses']);
  const normalizedUses = typeof step['uses'] === 'string' ? step['uses'].trim().toLowerCase() : '';
  const checkoutViolations = normalizedUses.startsWith('actions/checkout@')
    ? (() => {
        const parsedWith = UnknownRecordSchema.safeParse(step['with']);
        if (parsedWith.success && parsedWith.data['persist-credentials'] === false) {
          return [];
        }
        return [
          `${filePath} (${stepLocation}): actions/checkout には with.persist-credentials: false を指定してください`,
        ];
      })()
    : [];

  const githubScriptViolations = normalizedUses.startsWith('actions/github-script@')
    ? (() => {
        const parsedWith = UnknownRecordSchema.safeParse(step['with']);
        const script = parsedWith.success ? parsedWith.data['script'] : undefined;
        return typeof script === 'string'
          ? findDisallowedExpressions(script).map(
              (expression) =>
                `${filePath} (${stepLocation}): ${expression} を actions/github-script の with.script に直接埋め込むとコードとして実行されます。env に渡して process.env から参照してください`,
            )
          : [];
      })()
    : [];

  return [...runViolations, ...usesViolations, ...checkoutViolations, ...githubScriptViolations];
};

const checkTopLevelPermissions = (
  filePath: string,
  permissions: unknown,
  policy: { readonly allowed: PermissionMap; readonly hasExtra: boolean },
): readonly string[] => {
  const { allowed, hasExtra } = policy;
  const expectedLabel = formatPermissions(allowed);
  if (permissions === undefined) {
    return [
      `${filePath}: トップレベルの permissions が未指定です。permissions: ${expectedLabel} を指定してください`,
    ];
  }
  const parsed = UnknownRecordSchema.safeParse(permissions);
  if (!parsed.success) {
    return [
      `${filePath}: トップレベルの permissions が最小権限ではありません。permissions: ${expectedLabel} を指定してください`,
    ];
  }
  const exceeded = findExceededPermissions(parsed.data, allowed);
  if (exceeded.length > 0) {
    return [
      `${filePath}: トップレベルの permissions (${exceeded.join(', ')}) が許可範囲を超えています。permissions: ${expectedLabel} の範囲内に収めるか EXTRA_WORKFLOW_PERMISSIONS に明示追加してください`,
    ];
  }
  if (!hasExtra) {
    const keys = Object.keys(parsed.data);
    if (keys.length !== 1 || parsed.data['contents'] !== 'read') {
      return [
        `${filePath}: トップレベルの permissions が既定の最小権限と一致しません。permissions: { contents: read } を指定してください`,
      ];
    }
  }
  return [];
};

const checkJobPermissions = (
  filePath: string,
  jobId: string,
  permissions: unknown,
  allowed: PermissionMap,
): readonly string[] => {
  if (permissions === undefined) {
    return [];
  }
  const expectedLabel = formatPermissions(allowed);
  const parsed = UnknownRecordSchema.safeParse(permissions);
  if (!parsed.success) {
    return [
      `${filePath} (jobs.${jobId}): ジョブ単位の permissions で権限を再拡大しています。ジョブの permissions を削除するか ${expectedLabel} の範囲内に留めてください`,
    ];
  }
  const exceeded = findExceededPermissions(parsed.data, allowed);
  if (exceeded.length > 0) {
    return [
      `${filePath} (jobs.${jobId}): ジョブ単位の permissions で権限を再拡大しています (${exceeded.join(', ')})。ジョブの permissions を削除するか ${expectedLabel} の範囲内に留めてください`,
    ];
  }
  return [];
};

const checkWorkflowTriggers = (filePath: string, onValue: unknown): readonly string[] => {
  if (onValue === undefined) {
    return [
      `${filePath}: トップレベルの on が未指定です。pull_request などの安全なトリガーを指定してください`,
    ];
  }
  if (typeof onValue === 'string') {
    return onValue === 'pull_request_target'
      ? [
          `${filePath}: on に pull_request_target が指定されています。代わりに pull_request を使用してください`,
        ]
      : [];
  }
  const parsedArray = StringArraySchema.safeParse(onValue);
  if (parsedArray.success) {
    return parsedArray.data.includes('pull_request_target')
      ? [
          `${filePath}: on に pull_request_target が指定されています。代わりに pull_request を使用してください`,
        ]
      : [];
  }
  const parsedRecord = UnknownRecordSchema.safeParse(onValue);
  if (parsedRecord.success) {
    return Object.hasOwn(parsedRecord.data, 'pull_request_target')
      ? [
          `${filePath}: on に pull_request_target が指定されています。代わりに pull_request を使用してください`,
        ]
      : [];
  }
  return [
    `${filePath}: on の形式が不正です。pull_request などの安全なトリガーを指定してください`,
  ];
};

const checkContainerImageDigest = (
  filePath: string,
  location: string,
  rawImage: unknown,
): readonly string[] => {
  if (typeof rawImage !== 'string') {
    return [
      `${filePath} (${location}): image は文字列で指定し、@sha256:<64 桁のダイジェスト> で固定してください`,
    ];
  }
  const image = rawImage.trim();
  return CONTAINER_IMAGE_DIGEST_PATTERN.test(image)
    ? []
    : [
        `${filePath} (${location}): ${image} はタグ指定ではなく @sha256:<64 桁のダイジェスト> で固定してください`,
      ];
};

const checkJobContainerSecurity = (
  filePath: string,
  jobId: string,
  rawContainer: unknown,
): readonly string[] => {
  if (rawContainer === undefined) {
    return [];
  }
  const location = `jobs.${jobId}.container`;
  if (typeof rawContainer === 'string') {
    return checkContainerImageDigest(filePath, location, rawContainer);
  }
  const parsedContainer = UnknownRecordSchema.safeParse(rawContainer);
  if (!parsedContainer.success) {
    return [
      `${filePath} (${location}): container は文字列または image を含むオブジェクトで指定し、@sha256:<64 桁のダイジェスト> で固定してください`,
    ];
  }
  return checkContainerImageDigest(filePath, location, parsedContainer.data['image']);
};

const checkJobServicesSecurity = (
  filePath: string,
  jobId: string,
  rawServices: unknown,
): readonly string[] => {
  if (rawServices === undefined) {
    return [];
  }
  const parsedServices = UnknownRecordSchema.safeParse(rawServices);
  if (!parsedServices.success) {
    return [
      `${filePath} (jobs.${jobId}.services): services はオブジェクトで指定し、各 image を @sha256:<64 桁のダイジェスト> で固定してください`,
    ];
  }
  return Object.entries(parsedServices.data).flatMap(([serviceName, rawService]) => {
    const location = `jobs.${jobId}.services.${serviceName}.image`;
    const parsedService = UnknownRecordSchema.safeParse(rawService);
    if (!parsedService.success) {
      return [
        `${filePath} (${location}): service 定義は image を含むオブジェクトで指定し、@sha256:<64 桁のダイジェスト> で固定してください`,
      ];
    }
    return checkContainerImageDigest(filePath, location, parsedService.data['image']);
  });
};

const checkWorkflowSecurity = (
  filePath: string,
  rawYaml: string,
  extraPermissions: ExtraWorkflowPermissionsTable = EXTRA_WORKFLOW_PERMISSIONS,
): readonly string[] => {
  const parsedDoc = UnknownRecordSchema.safeParse(loadYaml(rawYaml));
  if (!parsedDoc.success) {
    return [`${filePath}: ワークフロー YAML のルートはオブジェクトである必要があります`];
  }
  const doc = parsedDoc.data;
  const permissionPolicy = resolveAllowedPermissions(filePath, extraPermissions);
  const triggerViolations = checkWorkflowTriggers(filePath, doc['on']);
  const permissionViolations = checkTopLevelPermissions(
    filePath,
    doc['permissions'],
    permissionPolicy,
  );

  const parsedJobs = UnknownRecordSchema.safeParse(doc['jobs']);
  const jobViolations = parsedJobs.success
    ? Object.entries(parsedJobs.data).flatMap(([jobId, rawJob]) => {
        const parsedJob = UnknownRecordSchema.safeParse(rawJob);
        if (!parsedJob.success) {
          return [`${filePath} (jobs.${jobId}): ジョブ定義はオブジェクトで指定してください`];
        }
        const job = parsedJob.data;
        const jobPermViolations = checkJobPermissions(
          filePath,
          jobId,
          job['permissions'],
          permissionPolicy.allowed,
        );
        const jobUsesViolations =
          job['uses'] !== undefined
            ? checkUsesReference(filePath, `jobs.${jobId}.uses`, job['uses'])
            : [];
        const jobContainerViolations = checkJobContainerSecurity(
          filePath,
          jobId,
          job['container'],
        );
        const jobServicesViolations = checkJobServicesSecurity(
          filePath,
          jobId,
          job['services'],
        );
        const rawSteps = job['steps'];
        const stepViolations = Array.isArray(rawSteps)
          ? rawSteps.flatMap((rawStep, index) =>
              checkStepSecurity(filePath, `jobs.${jobId}.steps[${index + 1}]`, rawStep),
            )
          : [];
        return [
          ...jobPermViolations,
          ...jobUsesViolations,
          ...jobContainerViolations,
          ...jobServicesViolations,
          ...stepViolations,
        ];
      })
    : [`${filePath}: jobs がオブジェクトとして定義されていません`];

  return [...triggerViolations, ...permissionViolations, ...jobViolations];
};

const checkActionSecurity = (filePath: string, rawYaml: string): readonly string[] => {
  const parsedDoc = UnknownRecordSchema.safeParse(loadYaml(rawYaml));
  if (!parsedDoc.success) {
    return [`${filePath}: action YAML のルートはオブジェクトである必要があります`];
  }
  const parsedRuns = UnknownRecordSchema.safeParse(parsedDoc.data['runs']);
  if (!parsedRuns.success) {
    return [`${filePath}: runs がオブジェクトとして定義されていません`];
  }
  const runs = parsedRuns.data;
  if (runs['using'] === 'composite') {
    const rawSteps = runs['steps'];
    if (!Array.isArray(rawSteps)) {
      return [`${filePath}: composite action の runs.steps が配列ではありません`];
    }
    return rawSteps.flatMap((rawStep, index) =>
      checkStepSecurity(filePath, `runs.steps[${index + 1}]`, rawStep),
    );
  }
  if (runs['using'] === 'docker' && typeof runs['image'] === 'string') {
    const image = runs['image'].trim();
    if (image.startsWith('docker://')) {
      return checkUsesReference(filePath, 'runs.image', image);
    }
  }
  return [];
};

const listWorkflowFiles = (rootDir: string): readonly string[] => {
  const workflowsDir = join(rootDir, '.github', 'workflows');
  if (!existsSync(workflowsDir)) {
    return [];
  }
  return readdirSync(workflowsDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && WORKFLOW_FILE_PATTERN.test(entry.name))
    .map((entry) => join(workflowsDir, entry.name))
    .toSorted((a, b) => a.localeCompare(b));
};

const listActionFiles = (dir: string): readonly string[] => {
  if (!existsSync(dir)) {
    return [];
  }
  return readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) => {
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        return listActionFiles(fullPath);
      }
      return entry.isFile() && ACTION_FILE_PATTERN.test(entry.name) ? [fullPath] : [];
    })
    .toSorted((a, b) => a.localeCompare(b));
};

describe('ワークフロー安全境界テスト (R1)', () => {
  const sampleExtraPermissions: ExtraWorkflowPermissionsTable = {
    'pr-policy.yml': { 'pull-requests': 'read' },
  };

  describe('ワークフロー YAML の違反検出 (invalid)', () => {
    it.each([
      [
        '外部 Action の uses がタグ指定のまま',
        '.github/workflows/ci.yml',
        'on: { pull_request: null }\npermissions: { contents: read }\njobs: { a: { steps: [{ uses: actions/setup-node@v7 }] } }',
        undefined,
        ['.github/workflows/ci.yml', 'jobs.a.steps[1]', 'actions/setup-node@v7', '40 桁のコミット SHA'],
      ],
      [
        '外部 Action の uses がブランチ指定のまま',
        '.github/workflows/ci.yml',
        'on: { pull_request: null }\npermissions: { contents: read }\njobs: { a: { steps: [{ uses: actions/setup-node@main }] } }',
        undefined,
        ['.github/workflows/ci.yml', 'jobs.a.steps[1]', 'actions/setup-node@main', '40 桁のコミット SHA'],
      ],
      [
        '外部 Action の uses が短縮 SHA のまま',
        '.github/workflows/ci.yml',
        'on: { pull_request: null }\npermissions: { contents: read }\njobs: { a: { steps: [{ uses: actions/setup-node@3d3c42e }] } }',
        undefined,
        ['.github/workflows/ci.yml', 'jobs.a.steps[1]', 'actions/setup-node@3d3c42e', '40 桁のコミット SHA'],
      ],
      [
        '外部 Action の uses が非 16 進の 40 文字 ref',
        '.github/workflows/ci.yml',
        'on: { pull_request: null }\npermissions: { contents: read }\njobs: { a: { steps: [{ uses: actions/setup-node@zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz }] } }',
        undefined,
        [
          '.github/workflows/ci.yml',
          'jobs.a.steps[1]',
          'actions/setup-node@zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz',
          '40 桁のコミット SHA',
        ],
      ],
      [
        'トップレベルの permissions が未指定',
        '.github/workflows/ci.yml',
        'on: { pull_request: null }\njobs: { a: { steps: [{ run: pnpm test }] } }',
        undefined,
        ['.github/workflows/ci.yml', 'permissions: { contents: read }'],
      ],
      [
        'トップレベルの permissions が write 権限を含む',
        '.github/workflows/ci.yml',
        'on: { pull_request: null }\npermissions: { contents: write }\njobs: { a: { steps: [{ run: pnpm test }] } }',
        undefined,
        ['.github/workflows/ci.yml', 'contents: write', 'permissions: { contents: read }'],
      ],
      [
        '許可表にない追加権限をトップレベルに指定している',
        '.github/workflows/pr-policy.yml',
        'on: { pull_request: null }\npermissions: { contents: read, pull-requests: read }\njobs: { a: { steps: [{ run: pnpm test }] } }',
        undefined,
        [
          '.github/workflows/pr-policy.yml',
          'pull-requests: read',
          'permissions: { contents: read }',
        ],
      ],
      [
        '他ワークフロー向けの許可表では ci.yml に追加権限を許さない',
        '.github/workflows/ci.yml',
        'on: { pull_request: null }\npermissions: { contents: read, pull-requests: read }\njobs: { a: { steps: [{ run: pnpm test }] } }',
        sampleExtraPermissions,
        ['.github/workflows/ci.yml', 'pull-requests: read', 'permissions: { contents: read }'],
      ],
      [
        '許可表にあるワークフローでも許可レベルを超える write を指定している',
        '.github/workflows/pr-policy.yml',
        'on: { pull_request: null }\npermissions: { contents: read, pull-requests: write }\njobs: { a: { steps: [{ run: pnpm test }] } }',
        sampleExtraPermissions,
        [
          '.github/workflows/pr-policy.yml',
          'pull-requests: write',
          'permissions: { contents: read, pull-requests: read }',
        ],
      ],
      [
        '許可表にあるワークフローでも未許可スコープを追加している',
        '.github/workflows/pr-policy.yml',
        'on: { pull_request: null }\npermissions: { contents: read, pull-requests: read, issues: read }\njobs: { a: { steps: [{ run: pnpm test }] } }',
        sampleExtraPermissions,
        [
          '.github/workflows/pr-policy.yml',
          'issues: read',
          'permissions: { contents: read, pull-requests: read }',
        ],
      ],
      [
        'トップレベルの permissions が read-all 文字列',
        '.github/workflows/ci.yml',
        'on: { pull_request: null }\npermissions: read-all\njobs: { a: { steps: [{ run: pnpm test }] } }',
        undefined,
        ['.github/workflows/ci.yml', 'permissions: { contents: read }'],
      ],
      [
        'トップレベルの permissions が空オブジェクト（既定ワークフロー）',
        '.github/workflows/ci.yml',
        'on: { pull_request: null }\npermissions: {}\njobs: { a: { steps: [{ run: pnpm test }] } }',
        undefined,
        ['.github/workflows/ci.yml', 'permissions: { contents: read }'],
      ],
      [
        'on に pull_request_target がある（マップ記法）',
        '.github/workflows/ci.yml',
        'on: { pull_request_target: null }\npermissions: { contents: read }\njobs: { a: { steps: [{ run: pnpm test }] } }',
        undefined,
        ['.github/workflows/ci.yml', 'pull_request_target', 'pull_request'],
      ],
      [
        'on に pull_request_target がある（文字列記法）',
        '.github/workflows/ci.yml',
        'on: pull_request_target\npermissions: { contents: read }\njobs: { a: { steps: [{ run: pnpm test }] } }',
        undefined,
        ['.github/workflows/ci.yml', 'pull_request_target', 'pull_request'],
      ],
      [
        'on に pull_request_target がある（配列記法）',
        '.github/workflows/ci.yml',
        'on: [push, pull_request_target]\npermissions: { contents: read }\njobs: { a: { steps: [{ run: pnpm test }] } }',
        undefined,
        ['.github/workflows/ci.yml', 'pull_request_target', 'pull_request'],
      ],
      [
        'actions/checkout に persist-credentials: false がない',
        '.github/workflows/ci.yml',
        `on: { pull_request: null }\npermissions: { contents: read }\njobs: { a: { steps: [{ name: Checkout, uses: actions/checkout@${VALID_SHA} }] } }`,
        undefined,
        ['.github/workflows/ci.yml', 'jobs.a.steps[1] (Checkout)', 'persist-credentials: false'],
      ],
      [
        'actions/checkout の persist-credentials が true',
        '.github/workflows/ci.yml',
        `on: { pull_request: null }\npermissions: { contents: read }\njobs: { a: { steps: [{ uses: actions/checkout@${VALID_SHA}, with: { persist-credentials: true } }] } }`,
        undefined,
        ['.github/workflows/ci.yml', 'jobs.a.steps[1]', 'persist-credentials: false'],
      ],
      [
        'actions/checkout の persist-credentials が文字列 false',
        '.github/workflows/ci.yml',
        `on: { pull_request: null }\npermissions: { contents: read }\njobs: { a: { steps: [{ uses: actions/checkout@${VALID_SHA}, with: { persist-credentials: "false" } }] } }`,
        undefined,
        ['.github/workflows/ci.yml', 'jobs.a.steps[1]', 'persist-credentials: false'],
      ],
      [
        '大文字混じりの Actions/Checkout に persist-credentials: false がない',
        '.github/workflows/ci.yml',
        `on: { pull_request: null }\npermissions: { contents: read }\njobs: { a: { steps: [{ uses: Actions/Checkout@${VALID_SHA} }] } }`,
        undefined,
        ['.github/workflows/ci.yml', 'jobs.a.steps[1]', 'persist-credentials: false'],
      ],
      [
        'ジョブ単位の permissions で contents: write に再拡大している',
        '.github/workflows/ci.yml',
        'on: { pull_request: null }\npermissions: { contents: read }\njobs: { deploy: { permissions: { contents: write }, steps: [{ run: pnpm test }] } }',
        undefined,
        ['.github/workflows/ci.yml', 'jobs.deploy', 'contents: write', '{ contents: read }'],
      ],
      [
        'ジョブ単位の permissions で別スコープを追加している',
        '.github/workflows/ci.yml',
        'on: { pull_request: null }\npermissions: { contents: read }\njobs: { release: { permissions: { contents: read, id-token: write }, steps: [{ run: pnpm test }] } }',
        undefined,
        ['.github/workflows/ci.yml', 'jobs.release', 'id-token: write', '{ contents: read }'],
      ],
      [
        '許可表にあるワークフローでもジョブ単位の permissions で許可範囲を超えている',
        '.github/workflows/pr-policy.yml',
        'on: { pull_request: null }\npermissions: { contents: read, pull-requests: read }\njobs: { check: { permissions: { pull-requests: write }, steps: [{ run: pnpm test }] } }',
        sampleExtraPermissions,
        [
          '.github/workflows/pr-policy.yml',
          'jobs.check',
          'pull-requests: write',
          '{ contents: read, pull-requests: read }',
        ],
      ],
      [
        'ジョブ単位の permissions が write-all 文字列',
        '.github/workflows/ci.yml',
        'on: { pull_request: null }\npermissions: { contents: read }\njobs: { release: { permissions: write-all, steps: [{ run: pnpm test }] } }',
        undefined,
        ['.github/workflows/ci.yml', 'jobs.release', 'permissions', '{ contents: read }'],
      ],
      [
        'ジョブ単位の permissions が read-all 文字列',
        '.github/workflows/ci.yml',
        'on: { pull_request: null }\npermissions: { contents: read }\njobs: { audit: { permissions: read-all, steps: [{ run: pnpm test }] } }',
        undefined,
        ['.github/workflows/ci.yml', 'jobs.audit', 'permissions', '{ contents: read }'],
      ],
      [
        'ジョブ直下の uses（再利用ワークフロー）がタグ指定のまま',
        '.github/workflows/ci.yml',
        'on: { pull_request: null }\npermissions: { contents: read }\njobs: { call: { uses: org/repo/.github/workflows/reusable.yml@v1 } }',
        undefined,
        [
          '.github/workflows/ci.yml',
          'jobs.call.uses',
          'org/repo/.github/workflows/reusable.yml@v1',
          '40 桁のコミット SHA',
        ],
      ],
      [
        'ステップの docker:// がタグ指定のまま',
        '.github/workflows/ci.yml',
        'on: { pull_request: null }\npermissions: { contents: read }\njobs: { a: { steps: [{ uses: docker://alpine:3.19 }] } }',
        undefined,
        ['.github/workflows/ci.yml', 'jobs.a.steps[1]', 'docker://alpine:3.19', '@sha256:'],
      ],
      [
        'ステップの docker:// がタグもダイジェストもない',
        '.github/workflows/ci.yml',
        'on: { pull_request: null }\npermissions: { contents: read }\njobs: { a: { steps: [{ uses: docker://alpine }] } }',
        undefined,
        ['.github/workflows/ci.yml', 'jobs.a.steps[1]', 'docker://alpine', '@sha256:'],
      ],
      [
        'ステップの docker:// が短縮ダイジェストのまま',
        '.github/workflows/ci.yml',
        'on: { pull_request: null }\npermissions: { contents: read }\njobs: { a: { steps: [{ uses: docker://alpine@sha256:deadbeef }] } }',
        undefined,
        ['.github/workflows/ci.yml', 'jobs.a.steps[1]', 'docker://alpine@sha256:deadbeef', '@sha256:'],
      ],
      [
        '.github/actions/ の外のローカル Action を参照している',
        '.github/workflows/ci.yml',
        'on: { pull_request: null }\npermissions: { contents: read }\njobs: { a: { steps: [{ uses: ./tools/setup }] } }',
        undefined,
        ['.github/workflows/ci.yml', 'jobs.a.steps[1]', './tools/setup', './.github/actions/<name>'],
      ],
      [
        'リポジトリ直下 (./) のローカル Action を参照している',
        '.github/workflows/ci.yml',
        'on: { pull_request: null }\npermissions: { contents: read }\njobs: { a: { steps: [{ uses: ./ }] } }',
        undefined,
        ['.github/workflows/ci.yml', 'jobs.a.steps[1]', './', './.github/actions/<name>'],
      ],
      [
        'パストラバーサル (..) を含むローカル Action を参照している',
        '.github/workflows/ci.yml',
        'on: { pull_request: null }\npermissions: { contents: read }\njobs: { a: { steps: [{ uses: ./.github/actions/../../tools/setup }] } }',
        undefined,
        [
          '.github/workflows/ci.yml',
          'jobs.a.steps[1]',
          './.github/actions/../../tools/setup',
          './.github/actions/<name>',
        ],
      ],
      [
        '.github/workflows/ 配下で .yml/.yaml 以外のローカル参照を使っている',
        '.github/workflows/ci.yml',
        'on: { pull_request: null }\npermissions: { contents: read }\njobs: { call: { uses: ./.github/workflows/nested } }',
        undefined,
        [
          '.github/workflows/ci.yml',
          'jobs.call.uses',
          './.github/workflows/nested',
          './.github/workflows/<name>.yml',
        ],
      ],
      [
        'トップレベルの on が欠落している',
        '.github/workflows/ci.yml',
        'permissions: { contents: read }\njobs: { a: { steps: [{ run: pnpm test }] } }',
        undefined,
        ['.github/workflows/ci.yml', 'トップレベルの on が未指定', 'pull_request'],
      ],
      [
        'jobs がオブジェクトではない',
        '.github/workflows/ci.yml',
        'on: { pull_request: null }\npermissions: { contents: read }\njobs: []',
        undefined,
        ['.github/workflows/ci.yml', 'jobs がオブジェクトとして定義されていません'],
      ],
      [
        'ステップの uses が文字列ではない',
        '.github/workflows/ci.yml',
        'on: { pull_request: null }\npermissions: { contents: read }\njobs: { a: { steps: [{ uses: 123 }] } }',
        undefined,
        ['.github/workflows/ci.yml', 'jobs.a.steps[1]', 'uses は文字列で指定', '40 桁のコミット SHA'],
      ],
      [
        'ジョブの container（文字列）がタグ指定のまま',
        '.github/workflows/ci.yml',
        'on: { pull_request: null }\npermissions: { contents: read }\njobs: { a: { container: "node:26", steps: [{ run: pnpm test }] } }',
        undefined,
        ['.github/workflows/ci.yml', 'jobs.a.container', 'node:26', '@sha256:'],
      ],
      [
        'ジョブの container.image がタグ指定のまま',
        '.github/workflows/ci.yml',
        'on: { pull_request: null }\npermissions: { contents: read }\njobs: { a: { container: { image: "node:26" }, steps: [{ run: pnpm test }] } }',
        undefined,
        ['.github/workflows/ci.yml', 'jobs.a.container', 'node:26', '@sha256:'],
      ],
      [
        'ジョブの container.image が式 (${{ matrix.image }}) のまま',
        '.github/workflows/ci.yml',
        'on: { pull_request: null }\npermissions: { contents: read }\njobs: { a: { container: { image: "${{ matrix.image }}" }, steps: [{ run: pnpm test }] } }',
        undefined,
        ['.github/workflows/ci.yml', 'jobs.a.container', '${{ matrix.image }}', '@sha256:'],
      ],
      [
        'ジョブの container.image が短縮ダイジェストのまま',
        '.github/workflows/ci.yml',
        'on: { pull_request: null }\npermissions: { contents: read }\njobs: { a: { container: { image: "node@sha256:deadbeef" }, steps: [{ run: pnpm test }] } }',
        undefined,
        ['.github/workflows/ci.yml', 'jobs.a.container', 'node@sha256:deadbeef', '@sha256:'],
      ],
      [
        'ジョブの container オブジェクトに image が欠落している',
        '.github/workflows/ci.yml',
        'on: { pull_request: null }\npermissions: { contents: read }\njobs: { a: { container: { env: { CI: "1" } }, steps: [{ run: pnpm test }] } }',
        undefined,
        ['.github/workflows/ci.yml', 'jobs.a.container', '@sha256:'],
      ],
      [
        'ジョブの services.<name>.image がタグ指定のまま',
        '.github/workflows/ci.yml',
        'on: { pull_request: null }\npermissions: { contents: read }\njobs: { a: { services: { db: { image: "postgres:17" } }, steps: [{ run: pnpm test }] } }',
        undefined,
        ['.github/workflows/ci.yml', 'jobs.a.services.db', 'postgres:17', '@sha256:'],
      ],
      [
        'ジョブの services.<name>.image が式 (${{ matrix.db }}) のまま',
        '.github/workflows/ci.yml',
        'on: { pull_request: null }\npermissions: { contents: read }\njobs: { a: { services: { db: { image: "${{ matrix.db }}" } }, steps: [{ run: pnpm test }] } }',
        undefined,
        ['.github/workflows/ci.yml', 'jobs.a.services.db', '${{ matrix.db }}', '@sha256:'],
      ],
      [
        'ジョブの services がオブジェクトではない',
        '.github/workflows/ci.yml',
        'on: { pull_request: null }\npermissions: { contents: read }\njobs: { a: { services: [], steps: [{ run: pnpm test }] } }',
        undefined,
        ['.github/workflows/ci.yml', 'jobs.a.services', '@sha256:'],
      ],
      [
        'run に github.event.pull_request.title を直接埋め込んでいる',
        '.github/workflows/ci.yml',
        'on: { pull_request: null }\npermissions: { contents: read }\njobs: { a: { steps: [{ run: "echo ${{ github.event.pull_request.title }}" }] } }',
        undefined,
        [
          '.github/workflows/ci.yml',
          'jobs.a.steps[1]',
          'github.event.pull_request.title',
          'env',
        ],
      ],
      [
        'run に github.head_ref を直接埋め込んでいる',
        '.github/workflows/ci.yml',
        'on: { pull_request: null }\npermissions: { contents: read }\njobs: { a: { steps: [{ run: "git switch ${{ github.head_ref }}" }] } }',
        undefined,
        ['.github/workflows/ci.yml', 'jobs.a.steps[1]', 'github.head_ref', 'env'],
      ],
      [
        'run にブラケット記法 github.event[\'pull_request\'][\'title\'] を埋め込んでいる',
        '.github/workflows/ci.yml',
        'on: { pull_request: null }\npermissions: { contents: read }\njobs: { a: { steps: [{ run: "echo ${{ github.event[\'pull_request\'][\'title\'] }}" }] } }',
        undefined,
        ['.github/workflows/ci.yml', 'jobs.a.steps[1]', 'env'],
      ],
      [
        'run に toJSON(github.event) を直接埋め込んでいる',
        '.github/workflows/ci.yml',
        'on: { pull_request: null }\npermissions: { contents: read }\njobs: { a: { steps: [{ run: "echo ${{ toJSON(github.event) }}" }] } }',
        undefined,
        ['.github/workflows/ci.yml', 'jobs.a.steps[1]', 'toJSON(github.event)', 'env'],
      ],
      [
        'run に github.event.issue.body を直接埋め込んでいる',
        '.github/workflows/ci.yml',
        'on: { pull_request: null }\npermissions: { contents: read }\njobs: { a: { steps: [{ run: "echo ${{ github.event.issue.body }}" }] } }',
        undefined,
        ['.github/workflows/ci.yml', 'jobs.a.steps[1]', 'github.event.issue.body', 'env'],
      ],
      [
        'run に github.event.comment.body を直接埋め込んでいる',
        '.github/workflows/ci.yml',
        'on: { pull_request: null }\npermissions: { contents: read }\njobs: { a: { steps: [{ run: "echo ${{ github.event.comment.body }}" }] } }',
        undefined,
        ['.github/workflows/ci.yml', 'jobs.a.steps[1]', 'github.event.comment.body', 'env'],
      ],
      [
        'run に github.event.review.body を直接埋め込んでいる',
        '.github/workflows/ci.yml',
        'on: { pull_request: null }\npermissions: { contents: read }\njobs: { a: { steps: [{ run: "echo ${{ github.event.review.body }}" }] } }',
        undefined,
        ['.github/workflows/ci.yml', 'jobs.a.steps[1]', 'github.event.review.body', 'env'],
      ],
      [
        'run に github.event.head_commit.message を直接埋め込んでいる',
        '.github/workflows/ci.yml',
        'on: { pull_request: null }\npermissions: { contents: read }\njobs: { a: { steps: [{ run: "echo ${{ github.event.head_commit.message }}" }] } }',
        undefined,
        ['.github/workflows/ci.yml', 'jobs.a.steps[1]', 'github.event.head_commit.message', 'env'],
      ],
      [
        'actions/github-script の with.script に github.event.pull_request.body を直接埋め込んでいる',
        '.github/workflows/ci.yml',
        `on: { pull_request: null }\npermissions: { contents: read }\njobs: { a: { steps: [{ uses: actions/github-script@${VALID_SHA}, with: { script: "console.log('\${{ github.event.pull_request.body }}')" } }] } }`,
        undefined,
        [
          '.github/workflows/ci.yml',
          'jobs.a.steps[1]',
          'github.event.pull_request.body',
          'with.script',
          'env',
        ],
      ],
      [
        'run に env.PR_TITLE を ${{ env.PR_TITLE }} で再展開している',
        '.github/workflows/ci.yml',
        'on: { pull_request: null }\npermissions: { contents: read }\njobs: { a: { steps: [{ env: { PR_TITLE: "${{ github.event.pull_request.title }}" }, run: "echo \\"${{ env.PR_TITLE }}\\"" }] } }',
        undefined,
        ['.github/workflows/ci.yml', 'jobs.a.steps[1]', 'env.PR_TITLE', 'env'],
      ],
      [
        "run にブラケット記法 ${{ env['PR_TITLE'] }} で再展開している",
        '.github/workflows/ci.yml',
        'on: { pull_request: null }\npermissions: { contents: read }\njobs: { a: { steps: [{ run: "echo \\"${{ env[\'PR_TITLE\'] }}\\"" }] } }',
        undefined,
        ['.github/workflows/ci.yml', 'jobs.a.steps[1]', "env['PR_TITLE']", 'env'],
      ],
      [
        'actions/github-script の with.script に ${{ env.PR_TITLE }} を直接埋め込んでいる',
        '.github/workflows/ci.yml',
        `on: { pull_request: null }\npermissions: { contents: read }\njobs: { a: { steps: [{ uses: actions/github-script@${VALID_SHA}, env: { PR_TITLE: "\${{ github.event.pull_request.title }}" }, with: { script: "console.log('\${{ env.PR_TITLE }}')" } }] } }`,
        undefined,
        ['.github/workflows/ci.yml', 'jobs.a.steps[1]', 'env.PR_TITLE', 'with.script', 'env'],
      ],
      [
        'run に toJSON(github) を直接埋め込んでいる',
        '.github/workflows/ci.yml',
        'on: { pull_request: null }\npermissions: { contents: read }\njobs: { a: { steps: [{ run: "echo ${{ toJSON(github) }}" }] } }',
        undefined,
        ['.github/workflows/ci.yml', 'jobs.a.steps[1]', 'toJSON(github)', 'env'],
      ],
      [
        'run に github.event.commits[0].message を直接埋め込んでいる',
        '.github/workflows/ci.yml',
        'on: { push: null }\npermissions: { contents: read }\njobs: { a: { steps: [{ run: "echo ${{ github.event.commits[0].message }}" }] } }',
        undefined,
        ['.github/workflows/ci.yml', 'jobs.a.steps[1]', 'github.event.commits[0].message', 'env'],
      ],
      [
        'run に join(github.event.commits.*.message, ...) を直接埋め込んでいる',
        '.github/workflows/ci.yml',
        'on: { push: null }\npermissions: { contents: read }\njobs: { a: { steps: [{ run: "echo ${{ join(github.event.commits.*.message, \' \') }}" }] } }',
        undefined,
        [
          '.github/workflows/ci.yml',
          'jobs.a.steps[1]',
          "join(github.event.commits.*.message, ' ')",
          'env',
        ],
      ],
      [
        'run に toJSON(github.event.commits[0]) を直接埋め込んでいる',
        '.github/workflows/ci.yml',
        'on: { push: null }\npermissions: { contents: read }\njobs: { a: { steps: [{ run: "echo ${{ toJSON(github.event.commits[0]) }}" }] } }',
        undefined,
        ['.github/workflows/ci.yml', 'jobs.a.steps[1]', 'toJSON(github.event.commits[0])', 'env'],
      ],
      [
        'run に github.event.head_commit.author.name を直接埋め込んでいる',
        '.github/workflows/ci.yml',
        'on: { push: null }\npermissions: { contents: read }\njobs: { a: { steps: [{ run: "echo ${{ github.event.head_commit.author.name }}" }] } }',
        undefined,
        [
          '.github/workflows/ci.yml',
          'jobs.a.steps[1]',
          'github.event.head_commit.author.name',
          'env',
        ],
      ],
      [
        'run に github.event.changes.title.from を直接埋め込んでいる',
        '.github/workflows/ci.yml',
        'on: { pull_request: null }\npermissions: { contents: read }\njobs: { a: { steps: [{ run: "echo ${{ github.event.changes.title.from }}" }] } }',
        undefined,
        ['.github/workflows/ci.yml', 'jobs.a.steps[1]', 'github.event.changes.title.from', 'env'],
      ],
      [
        'run に github.event.discussion.title を直接埋め込んでいる',
        '.github/workflows/ci.yml',
        'on: { discussion: null }\npermissions: { contents: read }\njobs: { a: { steps: [{ run: "echo ${{ github.event.discussion.title }}" }] } }',
        undefined,
        ['.github/workflows/ci.yml', 'jobs.a.steps[1]', 'github.event.discussion.title', 'env'],
      ],
      [
        'run に github.event.pull_request.head.repo.default_branch を直接埋め込んでいる',
        '.github/workflows/ci.yml',
        'on: { pull_request: null }\npermissions: { contents: read }\njobs: { a: { steps: [{ run: "echo ${{ github.event.pull_request.head.repo.default_branch }}" }] } }',
        undefined,
        [
          '.github/workflows/ci.yml',
          'jobs.a.steps[1]',
          'github.event.pull_request.head.repo.default_branch',
          'env',
        ],
      ],
      [
        'run に文字列リテラル内の }} を含む式を埋め込んでいる',
        '.github/workflows/ci.yml',
        'on: { pull_request: null }\npermissions: { contents: read }\njobs: { a: { steps: [{ run: "echo ${{ format(\'{{0}} {0}\', github.head_ref) }}" }] } }',
        undefined,
        [
          '.github/workflows/ci.yml',
          'jobs.a.steps[1]',
          "format('{{0}} {0}', github.head_ref)",
          'env',
        ],
      ],
      [
        'run に secrets.API_TOKEN を直接埋め込んでいる',
        '.github/workflows/ci.yml',
        'on: { pull_request: null }\npermissions: { contents: read }\njobs: { a: { steps: [{ run: "curl -H ${{ secrets.API_TOKEN }}" }] } }',
        undefined,
        ['.github/workflows/ci.yml', 'jobs.a.steps[1]', 'secrets.API_TOKEN', 'env'],
      ],
    ])('%s', (_label, filePath, yaml, extraPermissions, expectedFragments) => {
      const violations = checkWorkflowSecurity(filePath, yaml, extraPermissions);
      expect(violations.length).toBeGreaterThan(0);
      const joined = violations.join('\n');
      for (const fragment of expectedFragments) {
        expect(joined).toContain(fragment);
      }
    });

    it('actions/checkout がタグ指定かつ persist-credentials 欠落のときは両方の違反を返す', () => {
      const violations = checkWorkflowSecurity(
        '.github/workflows/ci.yml',
        'on: { pull_request: null }\npermissions: { contents: read }\njobs: { a: { steps: [{ uses: actions/checkout@v7 }] } }',
      );
      expect(violations).toHaveLength(2);
      expect(violations.join('\n')).toContain('40 桁のコミット SHA');
      expect(violations.join('\n')).toContain('persist-credentials: false');
    });
  });

  describe('複合・Docker Action YAML の違反検出 (invalid)', () => {
    it.each([
      [
        '.github/actions/**/action.yml 内の外部 Action uses がタグ指定のまま',
        '.github/actions/setup/action.yml',
        'name: Setup\nruns:\n  using: composite\n  steps:\n    - uses: actions/setup-node@v7\n',
        [
          '.github/actions/setup/action.yml',
          'runs.steps[1]',
          'actions/setup-node@v7',
          '40 桁のコミット SHA',
        ],
      ],
      [
        '.github/actions/**/action.yml 内の actions/checkout に persist-credentials: false がない',
        '.github/actions/setup/action.yml',
        `name: Setup\nruns:\n  using: composite\n  steps:\n    - uses: actions/checkout@${VALID_SHA}\n`,
        ['.github/actions/setup/action.yml', 'runs.steps[1]', 'persist-credentials: false'],
      ],
      [
        '.github/actions/**/action.yml 内の composite docker:// がタグ指定のまま',
        '.github/actions/setup/action.yml',
        'name: Setup\nruns:\n  using: composite\n  steps:\n    - uses: docker://ghcr.io/org/tool:v1\n',
        ['.github/actions/setup/action.yml', 'runs.steps[1]', 'docker://ghcr.io/org/tool:v1', '@sha256:'],
      ],
      [
        '.github/actions/**/action.yml の Docker image がタグ指定のまま',
        '.github/actions/container/action.yml',
        'name: Container\nruns:\n  using: docker\n  image: docker://alpine:3.19\n',
        ['.github/actions/container/action.yml', 'runs.image', 'docker://alpine:3.19', '@sha256:'],
      ],
      [
        '.github/actions/**/action.yml 内から .github/actions/ の外のローカル Action を参照している',
        '.github/actions/setup/action.yml',
        'name: Setup\nruns:\n  using: composite\n  steps:\n    - uses: ./tools/setup\n',
        [
          '.github/actions/setup/action.yml',
          'runs.steps[1]',
          './tools/setup',
          './.github/actions/<name>',
        ],
      ],
      [
        'composite action の runs.steps が配列ではない',
        '.github/actions/setup/action.yml',
        'name: Setup\nruns:\n  using: composite\n  steps: {}\n',
        ['.github/actions/setup/action.yml', 'runs.steps が配列ではありません'],
      ],
      [
        '.github/actions/**/action.yml 内の composite run に github.event.pull_request.head.ref を直接埋め込んでいる',
        '.github/actions/setup/action.yml',
        'name: Setup\nruns:\n  using: composite\n  steps:\n    - shell: bash\n      run: echo ${{ github.event.pull_request.head.ref }}\n',
        [
          '.github/actions/setup/action.yml',
          'runs.steps[1]',
          'github.event.pull_request.head.ref',
          'env',
        ],
      ],
    ])('%s', (_label, filePath, yaml, expectedFragments) => {
      const violations = checkActionSecurity(filePath, yaml);
      expect(violations.length).toBeGreaterThan(0);
      const joined = violations.join('\n');
      for (const fragment of expectedFragments) {
        expect(joined).toContain(fragment);
      }
    });
  });

  describe('安全なワークフロー・Action YAML の通過 (valid)', () => {
    it.each([
      [
        'SHA 固定の actions/checkout + persist-credentials: false',
        '.github/workflows/ci.yml',
        `on: { pull_request: null }\npermissions: { contents: read }\njobs: { a: { steps: [{ uses: actions/checkout@${VALID_SHA}, with: { persist-credentials: false, fetch-depth: 0 } }] } }`,
        undefined,
      ],
      [
        './ で始まるローカル Action',
        '.github/workflows/ci.yml',
        'on: { pull_request: null }\npermissions: { contents: read }\njobs: { a: { steps: [{ uses: ./.github/actions/setup }] } }',
        undefined,
      ],
      [
        'SHA 固定の外部再利用ワークフロー',
        '.github/workflows/ci.yml',
        `on: { pull_request: null }\npermissions: { contents: read }\njobs: { call: { uses: org/repo/.github/workflows/reusable.yml@${VALID_SHA} } }`,
        undefined,
      ],
      [
        './ で始まるローカル再利用ワークフロー',
        '.github/workflows/ci.yml',
        'on: { pull_request: null }\npermissions: { contents: read }\njobs: { call: { uses: ./.github/workflows/reusable.yml } }',
        undefined,
      ],
      [
        'sha256 ダイジェスト固定の docker:// ステップ',
        '.github/workflows/ci.yml',
        `on: { pull_request: null }\npermissions: { contents: read }\njobs: { a: { steps: [{ uses: docker://alpine@${VALID_DOCKER_DIGEST} }] } }`,
        undefined,
      ],
      [
        'on の文字列記法 (pull_request) とジョブ単位の権限縮小 (permissions: {})',
        '.github/workflows/ci.yml',
        'on: pull_request\npermissions: { contents: read }\njobs: { a: { permissions: {}, steps: [{ run: pnpm test }] } }',
        undefined,
      ],
      [
        'on の配列記法 ([pull_request, push]) とジョブ単位の同一権限 ({ contents: read })',
        '.github/workflows/ci.yml',
        'on: [pull_request, push]\npermissions: { contents: read }\njobs: { a: { permissions: { contents: read }, steps: [{ run: pnpm test }] } }',
        undefined,
      ],
      [
        'ジョブ単位の権限縮小 (contents: none)',
        '.github/workflows/ci.yml',
        'on: { pull_request: null }\npermissions: { contents: read }\njobs: { a: { permissions: { contents: none }, steps: [{ run: pnpm test }] } }',
        undefined,
      ],
      [
        '許可表にある追加権限をトップレベルで指定するワークフロー',
        '.github/workflows/pr-policy.yml',
        'on: { pull_request: null }\npermissions: { contents: read, pull-requests: read }\njobs: { check: { steps: [{ run: pnpm test }] } }',
        sampleExtraPermissions,
      ],
      [
        '許可表にある追加権限のみをトップレベルで指定するワークフロー',
        '.github/workflows/pr-policy.yml',
        'on: { pull_request: null }\npermissions: { pull-requests: read }\njobs: { check: { steps: [{ run: pnpm test }] } }',
        sampleExtraPermissions,
      ],
      [
        '許可表にある追加権限をジョブ単位で指定するワークフロー',
        '.github/workflows/pr-policy.yml',
        'on: { pull_request: null }\npermissions: { contents: read }\njobs: { check: { permissions: { contents: read, pull-requests: read }, steps: [{ run: pnpm test }] } }',
        sampleExtraPermissions,
      ],
      [
        'sha256 ダイジェスト固定の container（文字列）',
        '.github/workflows/ci.yml',
        `on: { pull_request: null }\npermissions: { contents: read }\njobs: { a: { container: "node@${VALID_DOCKER_DIGEST}", steps: [{ run: pnpm test }] } }`,
        undefined,
      ],
      [
        'sha256 ダイジェスト固定の container.image（オブジェクト）と services.<name>.image',
        '.github/workflows/ci.yml',
        `on: { pull_request: null }\npermissions: { contents: read }\njobs: { a: { container: { image: "node:26@${VALID_DOCKER_DIGEST}" }, services: { db: { image: "postgres:17@${VALID_DOCKER_DIGEST}" } }, steps: [{ run: pnpm test }] } }`,
        undefined,
      ],
      [
        '信頼できない式を env 経由で参照する run ステップ',
        '.github/workflows/ci.yml',
        'on: { pull_request: null }\npermissions: { contents: read }\njobs: { a: { steps: [{ env: { PR_TITLE: "${{ github.event.pull_request.title }}" }, run: "echo \\"$PR_TITLE\\"" }] } }',
        undefined,
      ],
      [
        '安全な数値式 (${{ github.event.pull_request.number }}) を参照する run ステップ',
        '.github/workflows/ci.yml',
        'on: { pull_request: null }\npermissions: { contents: read }\njobs: { a: { steps: [{ run: "echo ${{ github.event.pull_request.number }}" }] } }',
        undefined,
      ],
      [
        'ステップ ID が env の outputs (${{ steps.env.outputs.x }}) を参照する run ステップ',
        '.github/workflows/ci.yml',
        'on: { pull_request: null }\npermissions: { contents: read }\njobs: { a: { steps: [{ run: "echo ${{ steps.env.outputs.x }}" }] } }',
        undefined,
      ],
      [
        '許可一覧にある式 (github.sha / matrix.node / runner.os / needs / inputs / vars) を参照する run ステップ',
        '.github/workflows/ci.yml',
        'on: { workflow_dispatch: null }\npermissions: { contents: read }\njobs: { a: { steps: [{ run: "echo ${{ github.sha }} ${{ matrix.node }} ${{ runner.os }} ${{ needs.build.outputs.tag }} ${{ inputs.target }} ${{ vars.NODE_ENV }}" }] } }',
        undefined,
      ],
      [
        'actions/github-script で env / context 経由で参照するステップ',
        '.github/workflows/ci.yml',
        `on: { pull_request: null }\npermissions: { contents: read }\njobs: { a: { steps: [{ uses: actions/github-script@${VALID_SHA}, env: { PR_TITLE: "\${{ github.event.pull_request.title }}" }, with: { script: "console.log(process.env.PR_TITLE)" } }] } }`,
        undefined,
      ],
    ])('%s は違反 0 件で通る', (_label, filePath, yaml, extraPermissions) => {
      expect(checkWorkflowSecurity(filePath, yaml, extraPermissions)).toEqual([]);
    });

    it.each([
      [
        'SHA 固定とローカル Action を使う composite action.yml',
        '.github/actions/setup/action.yml',
        `name: Setup\nruns:\n  using: composite\n  steps:\n    - uses: actions/checkout@${VALID_SHA}\n      with:\n        persist-credentials: false\n    - uses: ./.github/actions/sub\n`,
      ],
      [
        'sha256 ダイジェスト固定の docker action.yml',
        '.github/actions/container/action.yml',
        `name: Container\nruns:\n  using: docker\n  image: docker://alpine@${VALID_DOCKER_DIGEST}\n`,
      ],
      [
        'ローカル Dockerfile を指定する docker action.yml',
        '.github/actions/local/action.yml',
        'name: Local\nruns:\n  using: docker\n  image: Dockerfile\n',
      ],
    ])('%s は違反 0 件で通る', (_label, filePath, yaml) => {
      expect(checkActionSecurity(filePath, yaml)).toEqual([]);
    });
  });

  it('リポジトリ内の全ワークフローとローカル Action が安全境界を満たしている', () => {
    const workflowFiles = listWorkflowFiles(repoRoot);
    expect(workflowFiles.length).toBeGreaterThan(0);

    const workflowViolations = workflowFiles.flatMap((filePath) =>
      checkWorkflowSecurity(relative(repoRoot, filePath), readFileSync(filePath, 'utf8')),
    );
    expect(workflowViolations).toEqual([]);

    const actionFiles = listActionFiles(join(repoRoot, '.github', 'actions'));
    const actionViolations = actionFiles.flatMap((filePath) =>
      checkActionSecurity(relative(repoRoot, filePath), readFileSync(filePath, 'utf8')),
    );
    expect(actionViolations).toEqual([]);
  });
});

const RootPackageJsonSchema = z.object({
  engines: z.object({
    node: z.string(),
  }),
});

const MainPushConfigSchema = z.union([
  z.null(),
  z.strictObject({
    branches: z
      .array(z.string())
      .refine((names) => names.includes('main') && !names.some((name) => name.startsWith('!'))),
  }),
]);

const FORBIDDEN_PR_FILTERS = ['branches', 'branches-ignore', 'paths', 'paths-ignore'] as const;
const DEFAULT_PR_EVENT_TYPES = ['opened', 'synchronize', 'reopened'] as const;
const REQUIRED_VERIFY_COMMANDS = [
  'pnpm build',
  'pnpm typecheck',
  'pnpm lint',
  'pnpm test',
  'node packages/cli/dist/bin.js lint --json',
] as const;
const STRICT_INSTALL_COMMAND = 'pnpm install --frozen-lockfile';
const ENGINES_NODE_MAJOR_PATTERN = /^(?:>=|\^|~|=)?(\d+)(?:\.\d+(?:\.\d+)?)?$/;
const NODE_VERSION_MAJOR_PATTERN = /^(\d+)(?:\.(?:\d+|x)(?:\.(?:\d+|x))?)?$/;
const FAILURE_SUPPRESSION_PATTERNS: readonly RegExp[] = [
  /\|\|\s*(?:true|:|exit\s+0|echo\b)/,
  /;\s*(?:true|:|exit\s+0)(?:\s|$)/,
  /\bset\s+(?:-[a-zA-Z]*\s+)*\+e\b/,
  /\bset\s+\+o\s+errexit\b/,
  /\|\s*true(?:\s|$)/,
];
const ALLOWED_NON_PR_CONDITIONS: ReadonlySet<string> = new Set([
  "github.event_name != 'pull_request'",
  "github.event_name == 'push'",
  "github.event_name == 'push' || github.event_name == 'workflow_dispatch'",
  "github.event_name == 'workflow_dispatch' || github.event_name == 'push'",
]);

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const containsCommandReference = (runScript: string, command: string): boolean =>
  new RegExp(`(?:^|[\\s;&|(])${escapeRegExp(command)}(?:$|[\\s;&|)])`).test(runScript);

const hasFailureSuppression = (runScript: string): boolean =>
  FAILURE_SUPPRESSION_PATTERNS.some((pattern) => pattern.test(runScript));

const formatStepLocation = (
  jobId: string,
  index: number,
  step: Readonly<Record<string, unknown>>,
): string => {
  const stepName =
    typeof step['name'] === 'string' && step['name'].trim() !== ''
      ? ` (${step['name'].trim()})`
      : '';
  return `jobs.${jobId}.steps[${index + 1}]${stepName}`;
};

const isNonPrStrictInstallCondition = (rawIf: unknown): boolean => {
  if (rawIf === undefined) {
    return true;
  }
  if (typeof rawIf !== 'string') {
    return false;
  }
  const normalized = rawIf
    .trim()
    .replace(/^\$\{\{\s*([\s\S]*?)\s*\}\}$/, '$1')
    .replaceAll('"', "'")
    .replace(/\s+/g, ' ')
    .trim();
  return ALLOWED_NON_PR_CONDITIONS.has(normalized);
};

const checkCiPullRequestTrigger = (filePath: string, onValue: unknown): readonly string[] => {
  const missingMessage = `${filePath}: on.pull_request が未指定です。Stacked PR の中間段を含む全 PR で CI が起動するよう、pull_request: を絞り込みなしで指定してください`;
  if (typeof onValue === 'string') {
    return onValue === 'pull_request' ? [] : [missingMessage];
  }
  const parsedArray = StringArraySchema.safeParse(onValue);
  if (parsedArray.success) {
    return parsedArray.data.includes('pull_request') ? [] : [missingMessage];
  }
  const parsedRecord = UnknownRecordSchema.safeParse(onValue);
  if (!parsedRecord.success || !Object.hasOwn(parsedRecord.data, 'pull_request')) {
    return [missingMessage];
  }
  const prConfig = parsedRecord.data['pull_request'];
  if (prConfig === null || prConfig === undefined) {
    return [];
  }
  const parsedPrConfig = UnknownRecordSchema.safeParse(prConfig);
  if (!parsedPrConfig.success) {
    return [
      `${filePath}: on.pull_request の形式が不正です。pull_request: を絞り込みなしで指定してください`,
    ];
  }
  const prData = parsedPrConfig.data;
  const filterViolations = FORBIDDEN_PR_FILTERS.flatMap((filterKey) =>
    Object.hasOwn(prData, filterKey) && prData[filterKey] !== undefined
      ? [
          `${filePath}: on.pull_request に ${filterKey} が指定されているため Stacked PR の中間段で CI が起動しなくなります。${filterKey} を削除し、pull_request: を絞り込みなしで指定してください`,
        ]
      : [],
  );
  const typesViolations =
    Object.hasOwn(prData, 'types') && prData['types'] !== undefined
      ? (() => {
          const parsedTypes = StringArraySchema.safeParse(prData['types']);
          if (!parsedTypes.success) {
            return [
              `${filePath}: on.pull_request.types の形式が不正です。types を省略するか、opened / synchronize / reopened をすべて含めてください`,
            ];
          }
          const missingTypes = DEFAULT_PR_EVENT_TYPES.filter(
            (eventType) => !parsedTypes.data.includes(eventType),
          );
          if (missingTypes.length === 0) {
            return [];
          }
          return [
            `${filePath}: on.pull_request.types に既定イベント (${missingTypes.join(', ')}) が含まれていないため PR の作成・更新時に CI が起動しなくなります。types を省略するか、opened / synchronize / reopened をすべて含めてください`,
          ];
        })()
      : [];

  return [...filterViolations, ...typesViolations];
};

const checkCiMainPushTrigger = (filePath: string, onValue: unknown): readonly string[] => {
  const parsedArray = StringArraySchema.safeParse(onValue);
  const parsedRecord = UnknownRecordSchema.safeParse(onValue);
  const runsOnMainPush =
    onValue === 'push' ||
    (parsedArray.success && parsedArray.data.includes('push')) ||
    (parsedRecord.success &&
      Object.hasOwn(parsedRecord.data, 'push') &&
      MainPushConfigSchema.safeParse(parsedRecord.data['push']).success);
  return runsOnMainPush
    ? []
    : [
        `${filePath}: main への push で CI が起動しないため、厳格な "${STRICT_INSTALL_COMMAND}" が実行されません。on.push を branches: [main] で指定してください`,
      ];
};

const findKeyViolations = (
  location: string,
  target: Readonly<Record<string, unknown>>,
  forbiddenKeys: readonly string[],
): readonly string[] =>
  forbiddenKeys
    .filter((key) => Object.hasOwn(target, key) && target[key] !== undefined)
    .map(
      (key) =>
        `${location}: 必須検証ステップの実行範囲を変える ${key} があります。${key} を削除し、リポジトリルートで常時実行してください`,
    );

const checkCiJobsScope = (
  filePath: string,
  rawJobs: unknown,
  enginesNode: string,
): readonly string[] => {
  const parsedJobs = UnknownRecordSchema.safeParse(rawJobs);
  if (!parsedJobs.success) {
    return [`${filePath}: jobs がオブジェクトとして定義されていません`];
  }

  const expectedMajorMatch = ENGINES_NODE_MAJOR_PATTERN.exec(enginesNode.trim());
  const expectedMajor = expectedMajorMatch?.[1] ?? null;

  const jobs = Object.entries(parsedJobs.data).flatMap(([jobId, rawJob]) => {
    const parsedJob = UnknownRecordSchema.safeParse(rawJob);
    if (!parsedJob.success) {
      return [];
    }
    const rawSteps = parsedJob.data['steps'];
    const steps = Array.isArray(rawSteps)
      ? rawSteps.flatMap((rawStep, index) => {
          const parsedStep = UnknownRecordSchema.safeParse(rawStep);
          return parsedStep.success
            ? [{ index, step: parsedStep.data, location: formatStepLocation(jobId, index, parsedStep.data) }]
            : [];
        })
      : [];
    return [{ jobId, job: parsedJob.data, steps }];
  });

  const commandViolations = REQUIRED_VERIFY_COMMANDS.flatMap((command) => {
    const exactMatches = jobs.flatMap(({ jobId, job, steps }) =>
      steps
        .filter(({ step }) => typeof step['run'] === 'string' && step['run'].trim() === command)
        .map(({ step, location }) => ({ jobId, job, step, location })),
    );

    const nonExactMatches = jobs.flatMap(({ steps }) =>
      steps
        .filter(
          ({ step }) =>
            typeof step['run'] === 'string' &&
            step['run'].trim() !== command &&
            containsCommandReference(step['run'], command),
        )
        .map(({ step, location }) => ({
          location,
          runScript: typeof step['run'] === 'string' ? step['run'] : '',
        })),
    );

    const nonExactViolations = nonExactMatches.flatMap(({ location, runScript }) => {
      if (hasFailureSuppression(runScript)) {
        return [
          `${filePath} (${location}): "${command}" の失敗を握りつぶす記述があります。単独の run: ${command} にしてください`,
        ];
      }
      if (exactMatches.length === 0) {
        return [
          `${filePath} (${location}): "${command}" が他のコマンドと連結されています。run: ${command} を独立したステップとして記述してください`,
        ];
      }
      return [];
    });

    const exactConditionViolations = exactMatches.flatMap(({ jobId, job, step, location }) => [
      ...(job['if'] !== undefined
        ? [
            `${filePath} (jobs.${jobId}): 必須検証ステップ "${command}" を含むジョブに if 条件があります。if を削除して常時実行してください`,
          ]
        : []),
      ...(job['continue-on-error'] !== undefined
        ? [
            `${filePath} (jobs.${jobId}): 必須検証ステップ "${command}" を含むジョブに continue-on-error があります。continue-on-error を削除して失敗を検知してください`,
          ]
        : []),
      ...findKeyViolations(`${filePath} (jobs.${jobId})`, job, ['needs', 'defaults']),
      ...(step['if'] !== undefined
        ? [
            `${filePath} (${location}): 必須検証ステップ "${command}" に if 条件があります。if を削除して常時実行してください`,
          ]
        : []),
      ...(step['continue-on-error'] !== undefined
        ? [
            `${filePath} (${location}): 必須検証ステップ "${command}" に continue-on-error があります。continue-on-error を削除して失敗を検知してください`,
          ]
        : []),
      ...findKeyViolations(`${filePath} (${location})`, step, ['working-directory']),
    ]);

    if (exactMatches.length === 0 && nonExactMatches.length === 0) {
      return [
        `${filePath}: 必須検証コマンド "${command}" を単独で実行する run ステップがありません。run: ${command} を独立したステップとして追加してください`,
      ];
    }

    return [...nonExactViolations, ...exactConditionViolations];
  });

  const hasValidNonPrStrictInstall = jobs.some(
    ({ job, steps }) =>
      job['continue-on-error'] === undefined &&
      job['needs'] === undefined &&
      job['defaults'] === undefined &&
      isNonPrStrictInstallCondition(job['if']) &&
      steps.some(
        ({ step }) =>
          typeof step['run'] === 'string' &&
          step['run'].trim() === STRICT_INSTALL_COMMAND &&
          step['continue-on-error'] === undefined &&
          step['working-directory'] === undefined &&
          isNonPrStrictInstallCondition(step['if']),
      ),
  );

  const strictInstallViolations = hasValidNonPrStrictInstall
    ? []
    : [
        `${filePath}: PR 以外のイベントで実行される "${STRICT_INSTALL_COMMAND}" ステップがありません。if: github.event_name != 'pull_request'（または無条件）かつ continue-on-error なしで run: ${STRICT_INSTALL_COMMAND} を追加してください`,
      ];

  const nodeVersionViolations =
    expectedMajor === null
      ? [
          `${filePath}: ルート package.json の engines.node ("${enginesNode}") からメジャー版を判定できません`,
        ]
      : (() => {
          const nodeSteps = jobs.flatMap(({ steps }) =>
            steps.filter(({ step }) => {
              const isSetupNode =
                typeof step['uses'] === 'string' &&
                step['uses'].trim().toLowerCase().startsWith('actions/setup-node@');
              const parsedWith = UnknownRecordSchema.safeParse(step['with']);
              const hasNodeVersion =
                parsedWith.success && Object.hasOwn(parsedWith.data, 'node-version');
              return isSetupNode || hasNodeVersion;
            }),
          );
          if (nodeSteps.length === 0) {
            return [
              `${filePath}: node-version を指定する actions/setup-node ステップがありません。with.node-version: "${expectedMajor}" を指定してください`,
            ];
          }
          return nodeSteps.flatMap(({ step, location }) => {
            const parsedWith = UnknownRecordSchema.safeParse(step['with']);
            const rawVersion = parsedWith.success ? parsedWith.data['node-version'] : undefined;
            if (rawVersion === undefined) {
              return [
                `${filePath} (${location}): actions/setup-node に with.node-version が指定されていません。engines.node (${enginesNode}) に合わせて node-version: "${expectedMajor}" を指定してください`,
              ];
            }
            if (typeof rawVersion !== 'string' && typeof rawVersion !== 'number') {
              return [
                `${filePath} (${location}): node-version の形式が不正です。node-version: "${expectedMajor}" を指定してください`,
              ];
            }
            const normalizedVersion = String(rawVersion).trim();
            const match = NODE_VERSION_MAJOR_PATTERN.exec(normalizedVersion);
            if (match?.[1] !== expectedMajor) {
              return [
                `${filePath} (${location}): node-version (${normalizedVersion}) がルート package.json の engines.node (${enginesNode} → メジャー版 ${expectedMajor}) と一致しません。node-version: "${expectedMajor}" を指定してください`,
              ];
            }
            return [];
          });
        })();

  return [...commandViolations, ...strictInstallViolations, ...nodeVersionViolations];
};

const checkCiWorkflowScope = (
  filePath: string,
  rawYaml: string,
  enginesNode: string,
): readonly string[] => {
  const parsedDoc = UnknownRecordSchema.safeParse(loadYaml(rawYaml));
  if (!parsedDoc.success) {
    return [`${filePath}: CI ワークフロー YAML のルートはオブジェクトである必要があります`];
  }
  const doc = parsedDoc.data;
  return [
    ...checkCiPullRequestTrigger(filePath, doc['on']),
    ...checkCiMainPushTrigger(filePath, doc['on']),
    ...findKeyViolations(filePath, doc, ['defaults']),
    ...checkCiJobsScope(filePath, doc['jobs'], enginesNode),
  ];
};

const buildBaseCiYaml = (overrides?: {
  readonly onSection?: string;
  readonly workflowHeaderExtra?: string;
  readonly jobHeaderExtra?: string;
  readonly setupNodeWith?: string;
  readonly includeSetupNode?: boolean;
  readonly strictInstallStep?: string;
  readonly verifySteps?: string;
  readonly extraJobs?: string;
}): string => {
  const onSection =
    overrides?.onSection ??
    ['on:', '  pull_request:', '  push:', '    branches:', '      - main'].join('\n');
  const workflowHeaderExtra = overrides?.workflowHeaderExtra ?? '';
  const jobHeaderExtra = overrides?.jobHeaderExtra ? `${overrides.jobHeaderExtra}\n` : '';
  const extraJobs = overrides?.extraJobs ?? '';
  const setupNodeStep =
    overrides?.includeSetupNode === false
      ? ''
      : [
          '      - name: Setup Node.js',
          `        uses: actions/setup-node@${VALID_SHA}`,
          overrides?.setupNodeWith ?? '        with:\n          node-version: "26"',
        ].join('\n');
  const strictInstallStep =
    overrides?.strictInstallStep ??
    [
      '      - name: Install dependencies (strict lockfile)',
      "        if: github.event_name != 'pull_request'",
      '        run: pnpm install --frozen-lockfile',
    ].join('\n');
  const verifySteps =
    overrides?.verifySteps ??
    [
      '      - name: Build',
      '        run: pnpm build',
      '      - name: Typecheck',
      '        run: pnpm typecheck',
      '      - name: Lint',
      '        run: pnpm lint',
      '      - name: Test',
      '        run: pnpm test',
      '      - name: Dogfood keel lint',
      '        run: node packages/cli/dist/bin.js lint --json',
    ].join('\n');

  return [
    'name: CI',
    onSection,
    'permissions:',
    '  contents: read',
    workflowHeaderExtra,
    'jobs:',
    '  verify:',
    '    runs-on: ubuntu-latest',
    `${jobHeaderExtra}    steps:`,
    setupNodeStep,
    strictInstallStep,
    verifySteps,
    extraJobs,
  ]
    .filter((section) => section !== '')
    .join('\n');
};

describe('CI 検証範囲テスト (R2)', () => {
  describe('CI ワークフロー YAML の違反検出 (invalid)', () => {
    it.each([
      [
        'on.pull_request がない',
        buildBaseCiYaml({
          onSection: ['on:', '  push:', '    branches:', '      - main'].join('\n'),
        }),
        '>=26',
        ['.github/workflows/ci.yml', 'pull_request', '絞り込みなし'],
      ],
      [
        'on.pull_request が branches で絞られている',
        buildBaseCiYaml({
          onSection: ['on:', '  pull_request:', '    branches:', '      - main'].join('\n'),
        }),
        '>=26',
        ['.github/workflows/ci.yml', 'branches', 'Stacked PR'],
      ],
      [
        'on.pull_request が branches-ignore で絞られている',
        buildBaseCiYaml({
          onSection: ['on:', '  pull_request:', '    branches-ignore:', '      - wip'].join('\n'),
        }),
        '>=26',
        ['.github/workflows/ci.yml', 'branches-ignore', 'Stacked PR'],
      ],
      [
        'on.pull_request が paths で絞られている',
        buildBaseCiYaml({
          onSection: ['on:', '  pull_request:', '    paths:', '      - packages/**'].join('\n'),
        }),
        '>=26',
        ['.github/workflows/ci.yml', 'paths', 'Stacked PR'],
      ],
      [
        'on.pull_request が paths-ignore で絞られている',
        buildBaseCiYaml({
          onSection: ['on:', '  pull_request:', '    paths-ignore:', '      - docs/**'].join('\n'),
        }),
        '>=26',
        ['.github/workflows/ci.yml', 'paths-ignore', 'Stacked PR'],
      ],
      [
        'on.pull_request.types から synchronize が外れている',
        buildBaseCiYaml({
          onSection: ['on:', '  pull_request:', '    types:', '      - opened', '      - reopened'].join('\n'),
        }),
        '>=26',
        ['.github/workflows/ci.yml', 'types', 'synchronize'],
      ],
      [
        'on.pull_request.types から opened が外れている',
        buildBaseCiYaml({
          onSection: ['on:', '  pull_request:', '    types:', '      - synchronize'].join('\n'),
        }),
        '>=26',
        ['.github/workflows/ci.yml', 'types', 'opened'],
      ],
      [
        'pnpm test のステップが欠けている',
        buildBaseCiYaml({
          verifySteps: [
            '      - name: Build',
            '        run: pnpm build',
            '      - name: Typecheck',
            '        run: pnpm typecheck',
            '      - name: Lint',
            '        run: pnpm lint',
            '      - name: Dogfood keel lint',
            '        run: node packages/cli/dist/bin.js lint --json',
          ].join('\n'),
        }),
        '>=26',
        ['.github/workflows/ci.yml', 'pnpm test', '独立した'],
      ],
      [
        'node packages/cli/dist/bin.js lint --json のステップが欠けている',
        buildBaseCiYaml({
          verifySteps: [
            '      - name: Build',
            '        run: pnpm build',
            '      - name: Typecheck',
            '        run: pnpm typecheck',
            '      - name: Lint',
            '        run: pnpm lint',
            '      - name: Test',
            '        run: pnpm test',
          ].join('\n'),
        }),
        '>=26',
        ['.github/workflows/ci.yml', 'node packages/cli/dist/bin.js lint --json', '独立した'],
      ],
      [
        '検証コマンドを && で 1 ステップに連結している',
        buildBaseCiYaml({
          verifySteps: [
            '      - name: Build and Test',
            '        run: pnpm build && pnpm test',
            '      - name: Typecheck',
            '        run: pnpm typecheck',
            '      - name: Lint',
            '        run: pnpm lint',
            '      - name: Dogfood keel lint',
            '        run: node packages/cli/dist/bin.js lint --json',
          ].join('\n'),
        }),
        '>=26',
        ['.github/workflows/ci.yml', 'pnpm build', 'pnpm test'],
      ],
      [
        '検証ステップに continue-on-error: true がある',
        buildBaseCiYaml({
          verifySteps: [
            '      - name: Build',
            '        run: pnpm build',
            '      - name: Typecheck',
            '        run: pnpm typecheck',
            '      - name: Lint',
            '        run: pnpm lint',
            '      - name: Test',
            '        continue-on-error: true',
            '        run: pnpm test',
            '      - name: Dogfood keel lint',
            '        run: node packages/cli/dist/bin.js lint --json',
          ].join('\n'),
        }),
        '>=26',
        ['.github/workflows/ci.yml', 'jobs.verify', 'continue-on-error'],
      ],
      [
        '検証ステップに if 条件がある',
        buildBaseCiYaml({
          verifySteps: [
            '      - name: Build',
            '        run: pnpm build',
            '      - name: Typecheck',
            '        run: pnpm typecheck',
            '      - name: Lint',
            '        run: pnpm lint',
            '      - name: Test',
            "        if: github.event_name == 'push'",
            '        run: pnpm test',
            '      - name: Dogfood keel lint',
            '        run: node packages/cli/dist/bin.js lint --json',
          ].join('\n'),
        }),
        '>=26',
        ['.github/workflows/ci.yml', 'jobs.verify', 'if'],
      ],
      [
        '検証ステップを含むジョブに if 条件がある',
        buildBaseCiYaml({
          jobHeaderExtra: "    if: github.event_name == 'push'",
        }),
        '>=26',
        ['.github/workflows/ci.yml', 'jobs.verify', 'if'],
      ],
      [
        '検証ステップを含むジョブに continue-on-error: true がある',
        buildBaseCiYaml({
          jobHeaderExtra: '    continue-on-error: true',
        }),
        '>=26',
        ['.github/workflows/ci.yml', 'jobs.verify', 'continue-on-error'],
      ],
      [
        '検証コマンドに || true の失敗握りつぶしがある',
        buildBaseCiYaml({
          verifySteps: [
            '      - name: Build',
            '        run: pnpm build',
            '      - name: Typecheck',
            '        run: pnpm typecheck',
            '      - name: Lint',
            '        run: pnpm lint',
            '      - name: Test',
            '        run: pnpm test || true',
            '      - name: Dogfood keel lint',
            '        run: node packages/cli/dist/bin.js lint --json',
          ].join('\n'),
        }),
        '>=26',
        ['.github/workflows/ci.yml', 'jobs.verify', 'pnpm test', '握りつぶ'],
      ],
      [
        '検証コマンドに ; true の失敗握りつぶしがある',
        buildBaseCiYaml({
          verifySteps: [
            '      - name: Build',
            '        run: pnpm build',
            '      - name: Typecheck',
            '        run: pnpm typecheck',
            '      - name: Lint',
            '        run: pnpm lint',
            '      - name: Test',
            '        run: pnpm test; true',
            '      - name: Dogfood keel lint',
            '        run: node packages/cli/dist/bin.js lint --json',
          ].join('\n'),
        }),
        '>=26',
        ['.github/workflows/ci.yml', 'jobs.verify', 'pnpm test', '握りつぶ'],
      ],
      [
        '検証コマンドに set +e がある',
        buildBaseCiYaml({
          verifySteps: [
            '      - name: Build',
            '        run: pnpm build',
            '      - name: Typecheck',
            '        run: pnpm typecheck',
            '      - name: Lint',
            '        run: pnpm lint',
            '      - name: Test',
            '        run: |',
            '          set +e',
            '          pnpm test',
            '      - name: Dogfood keel lint',
            '        run: node packages/cli/dist/bin.js lint --json',
          ].join('\n'),
        }),
        '>=26',
        ['.github/workflows/ci.yml', 'jobs.verify', 'pnpm test', '握りつぶ'],
      ],
      [
        'PR 以外向けの pnpm install --frozen-lockfile ステップがない',
        buildBaseCiYaml({
          strictInstallStep: [
            '      - name: Install dependencies',
            '        run: pnpm install --no-frozen-lockfile',
          ].join('\n'),
        }),
        '>=26',
        ['.github/workflows/ci.yml', 'pnpm install --frozen-lockfile'],
      ],
      [
        'pnpm install --frozen-lockfile が pull_request 専用になっている',
        buildBaseCiYaml({
          strictInstallStep: [
            '      - name: Install dependencies',
            "        if: github.event_name == 'pull_request'",
            '        run: pnpm install --frozen-lockfile',
          ].join('\n'),
        }),
        '>=26',
        ['.github/workflows/ci.yml', 'pnpm install --frozen-lockfile'],
      ],
      [
        'pnpm install --frozen-lockfile に continue-on-error: true がある',
        buildBaseCiYaml({
          strictInstallStep: [
            '      - name: Install dependencies (strict lockfile)',
            "        if: github.event_name != 'pull_request'",
            '        continue-on-error: true',
            '        run: pnpm install --frozen-lockfile',
          ].join('\n'),
        }),
        '>=26',
        ['.github/workflows/ci.yml', 'pnpm install --frozen-lockfile'],
      ],
      [
        'pnpm install --frozen-lockfile が || true で失敗を握りつぶしている',
        buildBaseCiYaml({
          strictInstallStep: [
            '      - name: Install dependencies (strict lockfile)',
            "        if: github.event_name != 'pull_request'",
            '        run: pnpm install --frozen-lockfile || true',
          ].join('\n'),
        }),
        '>=26',
        ['.github/workflows/ci.yml', 'pnpm install --frozen-lockfile'],
      ],
      [
        'pnpm install --frozen-lockfile が --lockfile-only だけで依存を展開しない',
        buildBaseCiYaml({
          strictInstallStep: [
            '      - name: Check lockfile only',
            "        if: github.event_name != 'pull_request'",
            '        run: pnpm install --frozen-lockfile --lockfile-only',
          ].join('\n'),
        }),
        '>=26',
        ['.github/workflows/ci.yml', 'pnpm install --frozen-lockfile'],
      ],
      [
        'pnpm install --frozen-lockfile の if が false になっている',
        buildBaseCiYaml({
          strictInstallStep: [
            '      - name: Install dependencies (strict lockfile)',
            '        if: false',
            '        run: pnpm install --frozen-lockfile',
          ].join('\n'),
        }),
        '>=26',
        ['.github/workflows/ci.yml', 'pnpm install --frozen-lockfile'],
      ],
      [
        'node-version が engines.node のメジャー版と一致しない（文字列 "24"）',
        buildBaseCiYaml({
          setupNodeWith: '        with:\n          node-version: "24"',
        }),
        '>=26',
        ['.github/workflows/ci.yml', 'node-version', '24', '26'],
      ],
      [
        'node-version が engines.node のメジャー版と一致しない（数値 22）',
        buildBaseCiYaml({
          setupNodeWith: '        with:\n          node-version: 22',
        }),
        '>=26',
        ['.github/workflows/ci.yml', 'node-version', '22', '26'],
      ],
      [
        'node-version が lts/* でメジャー版固定されていない',
        buildBaseCiYaml({
          setupNodeWith: '        with:\n          node-version: "lts/*"',
        }),
        '>=26',
        ['.github/workflows/ci.yml', 'node-version', 'lts/*', '26'],
      ],
      [
        'actions/setup-node に node-version が指定されていない',
        buildBaseCiYaml({
          setupNodeWith: '        with:\n          cache: pnpm',
        }),
        '>=26',
        ['.github/workflows/ci.yml', 'node-version', '26'],
      ],
      [
        'actions/setup-node ステップ自体が存在しない',
        buildBaseCiYaml({
          includeSetupNode: false,
        }),
        '>=26',
        ['.github/workflows/ci.yml', 'node-version', '26'],
      ],
      [
        'on に push がない（pull_request マップのみ）',
        buildBaseCiYaml({
          onSection: ['on:', '  pull_request:'].join('\n'),
        }),
        '>=26',
        ['.github/workflows/ci.yml', 'push', 'branches: [main]'],
      ],
      [
        'on が文字列記法 (pull_request) のみで push がない',
        buildBaseCiYaml({
          onSection: 'on: pull_request',
          strictInstallStep: [
            '      - name: Install dependencies',
            '        run: pnpm install --frozen-lockfile',
          ].join('\n'),
        }),
        '>=26',
        ['.github/workflows/ci.yml', 'push', 'branches: [main]'],
      ],
      [
        'on.push.branches が release のみで main を含まない',
        buildBaseCiYaml({
          onSection: ['on:', '  pull_request:', '  push:', '    branches:', '      - release'].join(
            '\n',
          ),
        }),
        '>=26',
        ['.github/workflows/ci.yml', 'push', 'branches: [main]'],
      ],
      [
        'on.push に paths フィルタがある',
        buildBaseCiYaml({
          onSection: [
            'on:',
            '  pull_request:',
            '  push:',
            '    branches:',
            '      - main',
            '    paths:',
            '      - packages/**',
          ].join('\n'),
        }),
        '>=26',
        ['.github/workflows/ci.yml', 'push', 'branches: [main]'],
      ],
      [
        'on.push.branches に否定パターン (!main) がある',
        buildBaseCiYaml({
          onSection: [
            'on:',
            '  pull_request:',
            '  push:',
            '    branches:',
            '      - main',
            '      - "!main"',
          ].join('\n'),
        }),
        '>=26',
        ['.github/workflows/ci.yml', 'push', 'branches: [main]'],
      ],
      [
        '検証ステップを含むジョブに needs がある',
        buildBaseCiYaml({
          jobHeaderExtra: '    needs: gate',
        }),
        '>=26',
        ['.github/workflows/ci.yml', 'jobs.verify', 'needs'],
      ],
      [
        '検証ステップを含むジョブに defaults.run.working-directory がある',
        buildBaseCiYaml({
          jobHeaderExtra: [
            '    defaults:',
            '      run:',
            '        working-directory: packages/ui',
          ].join('\n'),
        }),
        '>=26',
        ['.github/workflows/ci.yml', 'jobs.verify', 'defaults'],
      ],
      [
        'ワークフローのルートに defaults.run.working-directory がある',
        buildBaseCiYaml({
          workflowHeaderExtra: ['defaults:', '  run:', '    working-directory: packages/ui'].join(
            '\n',
          ),
        }),
        '>=26',
        ['.github/workflows/ci.yml', 'defaults'],
      ],
      [
        '必須検証ステップに working-directory がある',
        buildBaseCiYaml({
          verifySteps: [
            '      - name: Build',
            '        run: pnpm build',
            '      - name: Typecheck',
            '        run: pnpm typecheck',
            '      - name: Lint',
            '        run: pnpm lint',
            '      - name: Test',
            '        working-directory: packages/ui',
            '        run: pnpm test',
            '      - name: Dogfood keel lint',
            '        run: node packages/cli/dist/bin.js lint --json',
          ].join('\n'),
        }),
        '>=26',
        ['.github/workflows/ci.yml', 'jobs.verify', 'working-directory'],
      ],
    ])('%s', (_label, yaml, enginesNode, expectedFragments) => {
      const violations = checkCiWorkflowScope('.github/workflows/ci.yml', yaml, enginesNode);
      expect(violations.length).toBeGreaterThan(0);
      const joined = violations.join('\n');
      for (const fragment of expectedFragments) {
        expect(joined).toContain(fragment);
      }
    });
  });

  describe('正しい CI ワークフロー YAML の通過 (valid)', () => {
    it.each([
      ['標準構成の CI ワークフロー', buildBaseCiYaml(), '>=26'],
      [
        'on の配列記法 ([pull_request, push]) と無条件の pnpm install --frozen-lockfile',
        buildBaseCiYaml({
          onSection: 'on: [pull_request, push]',
          strictInstallStep: [
            '      - name: Install dependencies',
            '        run: pnpm install --frozen-lockfile',
          ].join('\n'),
        }),
        '>=26',
      ],
      [
        'on.push が絞り込みなし (push: null)',
        buildBaseCiYaml({
          onSection: ['on:', '  pull_request:', '  push:'].join('\n'),
        }),
        '>=26',
      ],
      [
        'on の配列記法 ([pull_request, push])',
        buildBaseCiYaml({
          onSection: 'on: [pull_request, push]',
        }),
        '>=26',
      ],
      [
        'on.pull_request.types に既定 3 イベントすべてと追加イベントを含み push もある',
        buildBaseCiYaml({
          onSection: [
            'on:',
            '  pull_request:',
            '    types:',
            '      - opened',
            '      - synchronize',
            '      - reopened',
            '      - ready_for_review',
            '  push:',
            '    branches:',
            '      - main',
          ].join('\n'),
        }),
        '>=26',
      ],
      [
        '必須検証を含まない別ジョブの needs は誤検知しない',
        buildBaseCiYaml({
          extraJobs: [
            '  report:',
            '    runs-on: ubuntu-latest',
            '    needs: verify',
            '    steps:',
            '      - run: echo done',
          ].join('\n'),
        }),
        '>=26',
      ],
      [
        'node-version が数値 26 で engines.node (>=26) と一致する',
        buildBaseCiYaml({
          setupNodeWith: '        with:\n          node-version: 26',
        }),
        '>=26',
      ],
      [
        'node-version が 26.x で engines.node (>=26) と一致する',
        buildBaseCiYaml({
          setupNodeWith: '        with:\n          node-version: "26.x"',
        }),
        '>=26',
      ],
      [
        'strict install が ${{ github.event_name == \'push\' }} 条件で実行される',
        buildBaseCiYaml({
          strictInstallStep: [
            '      - name: Install dependencies (strict lockfile)',
            "        if: ${{ github.event_name == 'push' }}",
            '        run: pnpm install --frozen-lockfile',
          ].join('\n'),
        }),
        '>=26',
      ],
      [
        '別名のスクリプト (pnpm test:e2e) が併置されても誤検知しない',
        buildBaseCiYaml({
          verifySteps: [
            '      - name: Build',
            '        run: pnpm build',
            '      - name: Typecheck',
            '        run: pnpm typecheck',
            '      - name: Lint',
            '        run: pnpm lint',
            '      - name: Test',
            '        run: pnpm test',
            '      - name: Extra suite',
            '        run: pnpm test:e2e',
            '      - name: Dogfood keel lint',
            '        run: node packages/cli/dist/bin.js lint --json',
          ].join('\n'),
        }),
        '>=26',
      ],
    ])('%s は違反 0 件で通る', (_label, yaml, enginesNode) => {
      expect(checkCiWorkflowScope('.github/workflows/ci.yml', yaml, enginesNode)).toEqual([]);
    });
  });

  it('.github/workflows/ci.yml が存在し、すべての CI 検証範囲を満たしている', () => {
    const ciWorkflowPath = join(repoRoot, '.github', 'workflows', 'ci.yml');
    expect(existsSync(ciWorkflowPath)).toBe(true);

    const parsedRootManifest = RootPackageJsonSchema.safeParse(
      JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')),
    );
    expect(parsedRootManifest.success).toBe(true);
    const enginesNode = parsedRootManifest.success ? parsedRootManifest.data.engines.node : '';

    const violations = checkCiWorkflowScope(
      '.github/workflows/ci.yml',
      readFileSync(ciWorkflowPath, 'utf8'),
      enginesNode,
    );
    expect(violations).toEqual([]);
  });
});
