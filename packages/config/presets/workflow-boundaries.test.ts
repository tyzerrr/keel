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

  if (step['uses'] === undefined) {
    return [];
  }

  const usesViolations = checkUsesReference(filePath, stepLocation, step['uses']);
  const checkoutViolations =
    typeof step['uses'] === 'string' &&
    step['uses'].trim().toLowerCase().startsWith('actions/checkout@')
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

  return [...usesViolations, ...checkoutViolations];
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
        const rawSteps = job['steps'];
        const stepViolations = Array.isArray(rawSteps)
          ? rawSteps.flatMap((rawStep, index) =>
              checkStepSecurity(filePath, `jobs.${jobId}.steps[${index + 1}]`, rawStep),
            )
          : [];
        return [...jobPermViolations, ...jobUsesViolations, ...stepViolations];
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
