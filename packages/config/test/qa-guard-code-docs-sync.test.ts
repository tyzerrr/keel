import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

const CLI_SOURCE_ROOT = join(REPOSITORY_ROOT, 'packages/cli/src');

const GUIDES: readonly string[] = [
  '.claude/skills/keel-qa/SKILL.md',
  '.claude/skills/keel-qa-loop/SKILL.md',
  '.claude/skills/keel-qa-loop/loop-templates.md',
];

const findProperty = (
  argument: ts.Expression | undefined,
  name: string,
): ts.ObjectLiteralElementLike | undefined =>
  argument !== undefined && ts.isObjectLiteralExpression(argument)
    ? argument.properties.find(
        (candidate) =>
          candidate.name !== undefined &&
          ts.isIdentifier(candidate.name) &&
          candidate.name.text === name,
      )
    : undefined;

const findMissingCodes = (guide: string, codes: readonly string[]): readonly string[] => {
  const words = new Set(
    [...guide.matchAll(/`([^`\n]+)`/g)].flatMap(([, span = '']) => span.match(/\w+/g) ?? []),
  );
  return codes.filter((code) => !words.has(code));
};

const findVariable = (node: ts.Node, name: string): ts.VariableDeclaration | undefined =>
  ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === name
    ? node
    : node
        .getChildren()
        .map((child) => findVariable(child, name))
        .find((declaration) => declaration !== undefined);

const readGuardCodes = (
  sourceText: string,
): { readonly codes: readonly string[]; readonly unreadable: readonly string[] } => {
  const sourceFile = ts.createSourceFile('source.ts', sourceText, ts.ScriptTarget.Latest, true);
  const initializer = findVariable(sourceFile, 'QaGuardErrorCodeSchema')?.initializer;
  if (initializer === undefined) {
    return { codes: [], unreadable: ['QaGuardErrorCodeSchema の宣言がありません'] };
  }
  const list =
    ts.isCallExpression(initializer) &&
    initializer.expression.getText() === 'QaErrorCodeSchema.extract'
      ? initializer.arguments[0]
      : undefined;
  if (list === undefined || !ts.isArrayLiteralExpression(list)) {
    return { codes: [], unreadable: [initializer.getText()] };
  }
  return {
    codes: list.elements.filter(ts.isStringLiteral).map(({ text }) => text),
    unreadable: list.elements
      .filter((element) => !ts.isStringLiteral(element))
      .map((element) => element.getText()),
  };
};

describe('ガードのエラーコードと QA の手順書の同期', () => {
  const { codes, unreadable } = readGuardCodes(
    readFileSync(join(CLI_SOURCE_ROOT, 'qa.type.ts'), 'utf8'),
  );

  it('guard_violation のコードの一覧を、すべて文字列リテラルとして読み取れる', () => {
    expect(
      unreadable,
      `qa.type.ts の QaGuardErrorCodeSchema を読み取れません: ${unreadable.join(' / ')}。QaErrorCodeSchema.extract(['<文字列>', …]) の形で直接書いてください`,
    ).toEqual([]);
    expect(codes).toContain('tracked_link_or_submodule');
    expect(codes).toContain('project_not_at_git_root');
    expect(codes).toContain('post_run_guard_failed');
  });

  it.each(GUIDES)('%s に、guard_violation のすべてのコードの扱いがある', (path) => {
    const missing = findMissingCodes(readFileSync(join(REPOSITORY_ROOT, path), 'utf8'), codes);

    expect(
      missing,
      `${path} に guard_violation のコード ${missing.join(', ')} の扱いがありません。終了コード 6 の分岐に足してください`,
    ).toEqual([]);
  });
});

const findArray = (node: ts.Node): ts.ArrayLiteralExpression | undefined =>
  ts.isArrayLiteralExpression(node)
    ? node
    : node
        .getChildren()
        .map(findArray)
        .find((array) => array !== undefined);

const readReason = (element: ts.Expression): { readonly name: string; readonly reason: string } => {
  const paths = findProperty(element, 'paths');
  const reason = findProperty(element, 'reason');
  return ts.isObjectLiteralExpression(element) &&
    element.properties.length === 2 &&
    paths !== undefined &&
    ts.isPropertyAssignment(paths) &&
    reason !== undefined &&
    ts.isPropertyAssignment(reason)
    ? { name: paths.initializer.getText(), reason: reason.initializer.getText() }
    : { name: element.getText(), reason: '' };
};

const collectReasons = (
  sourceText: string,
  functionName: string,
): readonly { readonly name: string; readonly reason: string }[] => {
  const sourceFile = ts.createSourceFile('source.ts', sourceText, ts.ScriptTarget.Latest, true);
  const declaration = findVariable(sourceFile, functionName);
  const reasons = declaration === undefined ? undefined : findArray(declaration);
  return reasons === undefined ? [] : reasons.elements.map(readReason);
};

const readGuardReasons = (
  functionName: string,
): readonly { readonly name: string; readonly reason: string }[] =>
  collectReasons(readFileSync(join(CLI_SOURCE_ROOT, 'qa-guard.ts'), 'utf8'), functionName);

describe('ガードの文面と、手順書が分岐に使う句の同期', () => {
  const FROZEN_PHRASE = '凍結したコミット';
  const ADDED_PHRASE = '以降に';
  const ALIAS_PHRASE = '綴りだけが違う名前';
  const reasons = new Map(
    ['describeUntrackableEntries', 'describeAliases']
      .flatMap(readGuardReasons)
      .map(({ name, reason }) => [name, reason]),
  );

  it.each([
    {
      functionName: 'describeUntrackableEntries',
      names: ['frozenLinks', 'frozenSubmodules', 'addedLinks', 'addedSubmodules'],
    },
    { functionName: 'describeAliases', names: ['frozenAliases', 'addedAliases'] },
  ])('$functionName の文面は、下の表にあるものだけである', ({ functionName, names }) => {
    expect(
      readGuardReasons(functionName).map(({ name }) => name),
      '手順書は、文面の句で分岐しています。文面を足すときは、下の表に名前と句を足し、手順書の分岐も直してください',
    ).toEqual(names);
  });

  it.each([
    { name: 'frozenLinks', phrase: FROZEN_PHRASE, other: ADDED_PHRASE },
    { name: 'frozenSubmodules', phrase: FROZEN_PHRASE, other: ADDED_PHRASE },
    { name: 'addedLinks', phrase: ADDED_PHRASE, other: FROZEN_PHRASE },
    { name: 'addedSubmodules', phrase: ADDED_PHRASE, other: FROZEN_PHRASE },
    { name: 'frozenAliases', phrase: FROZEN_PHRASE, other: ADDED_PHRASE },
    { name: 'addedAliases', phrase: ADDED_PHRASE, other: FROZEN_PHRASE },
  ])('$name の文面に「$phrase」だけが出る', ({ name, phrase, other }) => {
    const reason = reasons.get(name);

    expect(
      reason,
      `手順書が分岐に使う「${phrase}」が、ガードの文面にありません。文面と手順書を一緒に直してください`,
    ).toContain(phrase);
    expect(reason).not.toContain(other);
  });

  it.each(GUIDES)('%s が、2 つの句で分岐している', (path) => {
    const guide = readFileSync(join(REPOSITORY_ROOT, path), 'utf8');

    expect(guide).toContain(`「${FROZEN_PHRASE}」`);
    expect(guide).toContain(`「${ADDED_PHRASE}」`);
  });

  it.each(['frozenAliases', 'addedAliases'])(
    '%s の文面の「綴りだけが違う名前」で、3 つの手順書が分岐している',
    (name) => {
      expect(reasons.get(name)).toContain(ALIAS_PHRASE);
      GUIDES.forEach((path) => {
        expect(readFileSync(join(REPOSITORY_ROOT, path), 'utf8')).toContain(`「${ALIAS_PHRASE}」`);
      });
    },
  );

  it.each([
    {
      branch: '「綴りだけが違う名前」',
      end: '`forbidden_qa_artifact_tracked`',
      frozen: 'frozenAliases',
      added: 'addedAliases',
    },
    {
      branch: '`tracked_link_or_submodule` は、',
      end: '`project_not_at_git_root`',
      frozen: 'frozenLinks',
      added: 'addedLinks',
    },
  ])(
    'keel-qa の $branch の直し方は、凍結し直すかどうかがガードの文面と同じである',
    ({ branch, end, frozen, added }) => {
      const [, section = ''] = readFileSync(
        join(REPOSITORY_ROOT, '.claude/skills/keel-qa/SKILL.md'),
        'utf8',
      ).split(branch);
      const [frozenGuide = '', addedGuide = ''] = section
        .slice(0, section.indexOf(end))
        .split(`「${ADDED_PHRASE}」`);

      expect(reasons.get(frozen)).toContain('凍結し直してください');
      expect(frozenGuide).toContain(`「${FROZEN_PHRASE}」`);
      expect(frozenGuide).toContain('凍結し直す');
      expect(reasons.get(added)).toContain('凍結し直さず');
      expect(addedGuide).toContain('凍結し直さず');
    },
  );

  it.each(['tracked_link_or_submodule', 'project_not_at_git_root', 'qa_sha_not_ancestor'])(
    'L6 は、オーケストレーターが扱う %s の返却を、次の L5 へ渡さない',
    (code) => {
      const branches = readFileSync(
        join(REPOSITORY_ROOT, '.claude/skills/keel-qa-loop/SKILL.md'),
        'utf8',
      )
        .split('\n')
        .filter((line) => line.includes('- `guard_violation` で') && line.includes('へ渡さず'));

      expect(branches).toHaveLength(1);
      expect(branches[0]).toContain(`\`${code}\``);
    },
  );
});

const readGuardSource = (): string => readFileSync(join(CLI_SOURCE_ROOT, 'qa-guard.ts'), 'utf8');

const readNameList = (source: string, name: string): readonly string[] =>
  [
    ...(
      source.match(new RegExp(`const ${name}: readonly string\\[\\] = \\[([^\\]]*)\\]`))?.[1] ?? ''
    ).matchAll(/'([^']+)'/g),
  ].map(([, path = '']) => path);

describe('ガードが守る設定の一覧と、ループ側の手順書の同期', () => {
  const source = readGuardSource();
  const names = [
    ...readNameList(source, 'PROTECTED_CONFIG_PATHS'),
    ...readNameList(source, 'ROOT_TSCONFIG_PATHS'),
  ];

  it('一覧をソースから読み取れる', () => {
    expect(names).toContain('pnpm-workspace.yaml');
    expect(names).toContain('tsconfig.base.json');
  });

  it.each([
    '.claude/skills/keel-qa-loop/SKILL.md',
    '.claude/skills/keel-qa-loop/loop-templates.md',
  ])('%s の、守る設定を挙げた箇所すべてに、同じ名前が並んでいる', (path) => {
    const lists = readFileSync(join(REPOSITORY_ROOT, path), 'utf8')
      .split('\n')
      .filter((line) => line.includes('`keel.config.json`') && line.includes('`.keel-sha`'));

    expect(lists.length).toBeGreaterThan(0);
    lists.forEach((line) => {
      const listed = line.replaceAll('`.pnpmfile.*`', '`.pnpmfile.cjs`・`.pnpmfile.mjs`');
      const missing = names.filter(
        (name) => !listed.includes(`\`${name}\``) && !listed.includes(`\`${name}/\``),
      );
      expect(missing, `守る設定の一覧に足りない名前があります: ${line.slice(0, 80)}`).toEqual([]);
    });
  });
});

describe('ガードが秘密を確かめさせる設定と、ループ側の手順書の同期', () => {
  const source = readGuardSource();
  const secretFree =
    source.match(
      /const SECRET_FREE_CONFIG_PATHS: ReadonlySet<string> = new Set\(\[([^\]]*)\]\)/,
    )?.[1] ?? '';
  const rootTsconfigs = readNameList(source, 'ROOT_TSCONFIG_PATHS');
  const names = readNameList(source, 'PROTECTED_CONFIG_PATHS').filter(
    (name) => !secretFree.includes(`'${name}'`),
  );

  it('秘密を確かめなくてよい設定をソースから読み取れる', () => {
    expect(secretFree).toContain("'keel.config.json'");
    expect(secretFree).toContain('...ROOT_TSCONFIG_PATHS');
    expect(names).toContain('.npmrc');
  });

  it('秘密を含みうる設定として、tsconfig が指す先までの名前が並んでいる', () => {
    const listed = (
      readFileSync(join(REPOSITORY_ROOT, '.claude/skills/keel-qa-loop/SKILL.md'), 'utf8').match(
        /ただし ([^。]*)は認証情報などの秘密を含みうる/,
      )?.[1] ?? ''
    ).replaceAll('`.pnpmfile.*`', '`.pnpmfile.cjs`・`.pnpmfile.mjs`');

    expect(names.filter((name) => !listed.includes(`\`${name}\``))).toEqual([]);
    ['extends', 'references', ...rootTsconfigs].forEach((name) => {
      expect(listed).toContain(`\`${name}\``);
    });
  });
});

describe('ガードの .git の文面と、手順書の同期', () => {
  const HIDDEN_PHRASE = '.git という名前のもの';

  it('ガードの文面に句があり、3 つの手順書が分岐している', () => {
    expect(readGuardSource().match(/HIDDEN_ENTRIES_REASON =\s+'([^']*)'/)?.[1]).toContain(
      HIDDEN_PHRASE,
    );
    GUIDES.forEach((path) => {
      expect(readFileSync(join(REPOSITORY_ROOT, path), 'utf8')).toContain(`「${HIDDEN_PHRASE}」`);
    });
  });
});

describe('readGuardCodes', () => {
  it('QaGuardErrorCodeSchema の一覧だけを取り出す', () => {
    expect(
      readGuardCodes(`
        const QaErrorCodeSchema = z.enum(['a_code', 'b_code', 'c_code']);
        export const QaGuardErrorCodeSchema = QaErrorCodeSchema.extract(['a_code', 'b_code']);
      `),
    ).toEqual({ codes: ['a_code', 'b_code'], unreadable: [] });
  });

  it.each([
    {
      list: "QaErrorCodeSchema.extract(['a_code', ...OTHERS])",
      codes: ['a_code'],
      use: '...OTHERS',
    },
    { list: "QaErrorCodeSchema.extract(['a_code', B_CODE])", codes: ['a_code'], use: 'B_CODE' },
    {
      list: 'QaErrorCodeSchema.extract(CODES)',
      codes: [],
      use: 'QaErrorCodeSchema.extract(CODES)',
    },
    {
      list: "QaErrorCodeSchema.extract(['a_code']).or(Others)",
      codes: [],
      use: "QaErrorCodeSchema.extract(['a_code']).or(Others)",
    },
    {
      list: "QaErrorCodeSchema.exclude(['a_code'])",
      codes: [],
      use: "QaErrorCodeSchema.exclude(['a_code'])",
    },
  ])('$list のように一覧を読み切れない形は、見落とさずに挙げる', ({ list, codes, use }) => {
    expect(readGuardCodes(`const QaGuardErrorCodeSchema = ${list};`)).toEqual({
      codes,
      unreadable: [use],
    });
  });

  it('一覧の宣言が無いことを、見落とさずに挙げる', () => {
    expect(readGuardCodes('const QaErrorCodeSchema = z.enum([]);')).toEqual({
      codes: [],
      unreadable: ['QaGuardErrorCodeSchema の宣言がありません'],
    });
  });
});

describe('collectReasons', () => {
  it('関数が返す一覧の文面を、名前と一緒に取り出す', () => {
    expect(
      collectReasons(
        `
          const other = () => [{ paths: outside, reason: 'x' }];
          const describeEntries = ({ links }: { readonly links: readonly Path[] }): string =>
            [{ paths: links, reason: \`a\` }, { paths: modules, reason: 'b' }]
              .filter(({ paths }) => paths.length > 0)
              .join(' / ');
        `,
        'describeEntries',
      ),
    ).toEqual([
      { name: 'links', reason: '`a`' },
      { name: 'modules', reason: "'b'" },
    ]);
  });

  it.each(['...describeOthers()', '{ paths, reason }', '{ paths: links, ...rest }'])(
    '%s のように名前と文面を読めない要素は、見落とさずに挙げる',
    (element) => {
      expect(
        collectReasons(`const describeEntries = () => [${element}];`, 'describeEntries'),
      ).toEqual([{ name: element, reason: '' }]);
    },
  );
});

describe('findMissingCodes', () => {
  it('バッククォートの中に語として出ないコードを返す', () => {
    const guide = '`a_code`・`error.code === "b_code"`・c_code・`d_code_extra`・`x` e_code `y`\n';

    expect(findMissingCodes(guide, ['a_code', 'b_code', 'c_code', 'd_code', 'e_code'])).toEqual([
      'c_code',
      'd_code',
      'e_code',
    ]);
  });
});
