import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

const CLI_SOURCE_ROOT = join(REPOSITORY_ROOT, 'packages/cli/src');

const readBetween = (text: string, start: string, end: string): string => {
  const from = text.indexOf(start);
  const to = from === -1 ? -1 : text.indexOf(end, from + start.length);
  return to === -1 ? '' : text.slice(from, to);
};

type GuideSections = {
  readonly path: string;
  readonly guard: readonly [start: string, end: string];
  readonly links: readonly [start: string, end: string];
  readonly aliases: readonly [start: string, end: string];
};

const KEEL_QA_SECTIONS: GuideSections = {
  path: '.claude/skills/keel-qa/SKILL.md',
  guard: ['\n| `6` | `guard_violation` |', '\n| `'],
  links: ['`tracked_link_or_submodule` は、', '`project_not_at_git_root`'],
  aliases: ['「綴りだけが違う名前」', '`forbidden_qa_artifact_tracked`'],
};

const LOOP_SECTIONS: GuideSections = {
  path: '.claude/skills/keel-qa-loop/SKILL.md',
  guard: ['\n| `6` | `guard_violation` |', '\n| `'],
  links: ['`tracked_link_or_submodule`（', '`project_not_at_git_root`（'],
  aliases: [
    '「綴りだけが違う名前」',
    '`protected_e2e_modified` か `protected_config_modified` で、',
  ],
};

const TEMPLATE_SECTIONS: GuideSections = {
  path: '.claude/skills/keel-qa-loop/loop-templates.md',
  guard: ['\n   - `6`（`guard_violation`）', '\n   - `4`（`app_setup_error`）'],
  links: ['\n     4. `tracked_link_or_submodule`', '\n     5. '],
  aliases: ['\n     8. ', '\n     9. '],
};

const GUIDE_SECTIONS: readonly GuideSections[] = [
  KEEL_QA_SECTIONS,
  LOOP_SECTIONS,
  TEMPLATE_SECTIONS,
];

const readGuide = (path: string): string => readFileSync(join(REPOSITORY_ROOT, path), 'utf8');

const readGuardSection = ({ path, guard }: GuideSections): string =>
  readBetween(readGuide(path), ...guard);

const readGuardBranch = (sections: GuideSections, name: 'links' | 'aliases'): string =>
  readBetween(readGuardSection(sections), sections[name][0], sections[name][1]);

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

  it.each(GUIDE_SECTIONS)(
    '$path の終了コード 6 の分岐に、guard_violation のすべてのコードの扱いがある',
    (sections) => {
      const { path } = sections;
      const section = readGuardSection(sections);
      const exclusions = readBetween(section, '\n     2. ', '\n     3. ');
      const missing = findMissingCodes(
        section.replace(exclusions, () => ''),
        codes,
      );

      expect(
        missing,
        `${path} に guard_violation のコード ${missing.join(', ')} の扱いがありません。終了コード 6 の分岐に足してください`,
      ).toEqual([]);
    },
  );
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

  it.each(
    GUIDE_SECTIONS.flatMap((sections) => [
      { path: sections.path, name: 'links' as const, sections },
      { path: sections.path, name: 'aliases' as const, sections },
    ]),
  )('$path の $name の分岐が、2 つの句で分かれている', ({ name, sections }) => {
    const branch = readGuardBranch(sections, name);

    expect(branch).toContain(`「${FROZEN_PHRASE}」`);
    expect(branch).toContain(`「${ADDED_PHRASE}」`);
  });

  it.each(['frozenAliases', 'addedAliases'])(
    '%s の文面の「綴りだけが違う名前」で、3 つの手順書が分岐している',
    (name) => {
      expect(reasons.get(name)).toContain(ALIAS_PHRASE);
      GUIDE_SECTIONS.forEach((sections) => {
        expect(readGuardBranch(sections, 'aliases')).toContain(`「${ALIAS_PHRASE}」`);
      });
    },
  );

  it.each(['links', 'aliases'] as const)(
    'ひな形の $0 の分岐は、コミットするものがあるときだけコミットする',
    (name) => {
      const commands = readGuardBranch(TEMPLATE_SECTIONS, name)
        .split('\n')
        .filter((line) => line.includes('コミットする。'));

      expect(commands).toHaveLength(1);
      expect(commands[0]).toMatch(
        /diff --cached --quiet` が終了コード `1` なら、[^。]*コミットする。/,
      );
    },
  );

  it.each([TEMPLATE_SECTIONS, KEEL_QA_SECTIONS])(
    '$path の、綴りだけが違う名前を外すコマンドは、どれも手元のファイルを残す',
    (sections) => {
      const commands = [
        ...readGuardBranch(sections, 'aliases').matchAll(
          /`([^`\n]*\bgit --no-pager rm\b[^`\n]*)`/g,
        ),
      ].map(([, command = '']) => command);

      expect(commands.length).toBeGreaterThan(0);
      expect(
        commands.filter((command) => !command.split(' ').includes('--cached')),
        '--cached が無いと、保護対象のファイルまで手元から消えることがあります',
      ).toEqual([]);
    },
  );

  it.each([
    { name: 'aliases' as const, frozen: 'frozenAliases', added: 'addedAliases' },
    { name: 'links' as const, frozen: 'frozenLinks', added: 'addedLinks' },
  ])(
    'keel-qa の $name の直し方は、凍結し直すかどうかがガードの文面と同じである',
    ({ name, frozen, added }) => {
      const [frozenGuide = '', addedGuide = ''] = readGuardBranch(KEEL_QA_SECTIONS, name).split(
        `「${ADDED_PHRASE}」`,
      );

      expect(reasons.get(frozen)).toContain('凍結し直してください');
      expect(frozenGuide).toContain(`「${FROZEN_PHRASE}」`);
      expect(frozenGuide).toContain('凍結し直す');
      expect(reasons.get(added)).toContain('凍結し直さず');
      expect(addedGuide).toContain('凍結し直さず');
    },
  );

  const RETURNED_TO_HUMAN = [
    `「${ALIAS_PHRASE}」が Git に入っていない`,
    '同じパスで止まる',
    '`package.json#<key>` の形だけ',
  ];

  it.each([
    '`tracked_link_or_submodule`',
    '`project_not_at_git_root`',
    '`qa_sha_not_ancestor`',
    `「${ALIAS_PHRASE}」`,
    ...RETURNED_TO_HUMAN.slice(1),
  ])('L6 は、オーケストレーターが扱う %s の返却を、次の L5 へ渡さない', (returned) => {
    const branches = readGuide(LOOP_SECTIONS.path)
      .split('\n')
      .filter((line) => line.includes('- `guard_violation` で') && line.includes('へ渡さず'));

    expect(branches).toHaveLength(1);
    expect(branches[0]).toContain(returned);
  });

  it.each(RETURNED_TO_HUMAN)(
    'L5 の終了コード 6 の行は、「%s」の返却を受けたオーケストレーターに、人間の判断を受けさせる',
    (returned) => {
      expect(
        readBetween(
          readGuardSection(LOOP_SECTIONS),
          '返却を受けたオーケストレーターは、次の 3 つのどれかなら、次の L5 へ渡さずに人間の判断を受ける',
          '実行後の違反',
        ),
      ).toContain(returned);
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

  const entryNames = readNameList(
    readFileSync(join(CLI_SOURCE_ROOT, 'qa-guard-tsconfig.ts'), 'utf8'),
    'ROOT_ENTRY_PATHS',
  );

  it('一覧をソースから読み取れる', () => {
    expect(names).toContain('pnpm-workspace.yaml');
    expect(names).toContain('tsconfig.base.json');
    expect(entryNames).toContain('jsconfig.json');
  });

  it.each([
    { path: LOOP_SECTIONS.path, count: 2 },
    { path: TEMPLATE_SECTIONS.path, count: 3 },
  ])('$path の、守る設定を挙げた $count 箇所すべてに、同じ名前が並んでいる', ({ path, count }) => {
    const lists = readGuide(path)
      .split('\n')
      .flatMap((line, index, lines) =>
        line.includes('`keel.config.json`') && line.includes('`.keel-sha`')
          ? [line.startsWith('  - ') ? `${line}\n${lines[index + 1] ?? ''}` : line]
          : [],
      );

    expect(
      lists.length,
      '守る設定を挙げた箇所の数が変わりました。消したのでなければ、上の表の数を直してください',
    ).toBe(count);
    lists.forEach((line) => {
      const listed = line.replaceAll('`.pnpmfile.*`', '`.pnpmfile.cjs`・`.pnpmfile.mjs`');
      const missing = names.filter(
        (name) => !listed.includes(`\`${name}\``) && !listed.includes(`\`${name}/\``),
      );
      expect(missing, `守る設定の一覧に足りない名前があります: ${line.slice(0, 80)}`).toEqual([]);
      expect(line, '下の階層の .npmrc も守ることを書いてください').toMatch(
        /`\.npmrc`（[^）]*どの階層でも）/,
      );
      const [, entries = ''] =
        line.match(
          /案件の中のファイルのうち、(?:ルート|上)の (.*?) か `e2e\/` の tsconfig から `extends`・`references` でたどれるもの/,
        ) ?? [];
      expect(
        [...entries.matchAll(/`([^`]+)`/g)].map(([, name]) => name),
        `tsconfig からたどれるファイルの書き方か、たどり始める名前が、ガードと違います: ${line.slice(0, 80)}`,
      ).toEqual(entryNames);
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
      readGuardSection(LOOP_SECTIONS).match(/ただし ([^。]*)は認証情報などの秘密を含みうる/)?.[1] ??
      ''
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
    [
      readGuardSection(KEEL_QA_SECTIONS),
      readGuardSection(LOOP_SECTIONS),
      readBetween(readGuide(TEMPLATE_SECTIONS.path), '\n     10. ', TEMPLATE_SECTIONS.guard[1]),
    ].forEach((branch) => {
      expect(branch).toContain(`「${HIDDEN_PHRASE}」`);
    });
  });

  it.each([
    {
      path: KEEL_QA_SECTIONS.path,
      handling: readBetween(
        readGuardSection(KEEL_QA_SECTIONS),
        `「${HIDDEN_PHRASE}」`,
        '`forbidden_qa_artifact_tracked`',
      ),
    },
    {
      path: LOOP_SECTIONS.path,
      handling: readBetween(
        readGuardSection(LOOP_SECTIONS),
        `「${HIDDEN_PHRASE}」`,
        'オーケストレーターは人間の判断を受ける',
      ),
    },
    {
      path: TEMPLATE_SECTIONS.path,
      handling: readBetween(
        readGuide(TEMPLATE_SECTIONS.path),
        '\n     10. ',
        TEMPLATE_SECTIONS.guard[1],
      ),
    },
  ])('$path は、中身を戻せないので、消さずに返却させる', ({ handling }) => {
    expect(handling).toMatch(/消さずに[^。]*返却(?:する|し)/);
    expect(handling).not.toContain('削除');
  });

  it('ひな形の終了コード 6 は、未追跡のファイルを削除する 1 より前に、10 へ分岐する', () => {
    expect(
      readBetween(readGuardSection(TEMPLATE_SECTIONS), '`guard_violation`', '\n     1. '),
    ).toContain(`「${HIDDEN_PHRASE}」に並ぶパスは先に 10 のとおりに`);
  });

  it('L5 は返却を受けたオーケストレーターに人間の判断を受けさせ、L6 は次の L5 へ渡さない', () => {
    const handling = readBetween(
      readGuardSection(LOOP_SECTIONS),
      `「${HIDDEN_PHRASE}」`,
      '消すと戻せない',
    );
    const branches = readGuide(LOOP_SECTIONS.path)
      .split('\n')
      .filter((line) => line.includes('- `guard_violation` で') && line.includes('へ渡さず'));

    expect(handling).toContain('オーケストレーターは人間の判断を受ける');
    expect(branches).toHaveLength(1);
    expect(branches[0]).toContain(`「${HIDDEN_PHRASE}」`);
  });
});

describe('ガードが tsconfig をたどり切れないときの文面と、手順書の同期', () => {
  const LIMIT_PHRASE = 'リンク越しに読むファイルの数が上限';

  const limitGuides = [
    {
      path: KEEL_QA_SECTIONS.path,
      handling: readBetween(
        readGuardSection(KEEL_QA_SECTIONS),
        `「${LIMIT_PHRASE}」`,
        '`forbidden_qa_artifact_tracked`',
      ),
    },
    {
      path: LOOP_SECTIONS.path,
      handling: readBetween(
        readGuardSection(LOOP_SECTIONS),
        `「${LIMIT_PHRASE}」`,
        '`protected_e2e_modified` か `protected_config_modified` で、',
      ),
    },
    {
      path: TEMPLATE_SECTIONS.path,
      handling: readBetween(
        readGuide(TEMPLATE_SECTIONS.path),
        '\n     11. ',
        TEMPLATE_SECTIONS.guard[1],
      ),
    },
  ];

  it('ガードの文面に句があり、凍結し直さずに人に確かめさせる', () => {
    const message = readGuardSource().match(
      /newTooManyLinkedTsconfigsFailure = [\s\S]*?message: `([^\n]*)`,/,
    )?.[1];

    expect(message).toContain(LIMIT_PHRASE);
    expect(message).toContain('凍結し直さず、止めて人に確かめてください');
  });

  it.each(limitGuides)('$path は、凍結し直さずに返却させる', ({ handling }) => {
    expect(handling).toContain(`「${LIMIT_PHRASE}」`);
    expect(handling).toMatch(/凍結し直(?:さず|しも)/);
    expect(handling).toMatch(/返却(?:する|し)/);
  });

  it('ひな形の終了コード 6 は、コミットを打ち消す 2 より前に、11 へ分岐する', () => {
    expect(
      readBetween(readGuardSection(TEMPLATE_SECTIONS), '`guard_violation`', '\n     1. '),
    ).toContain(`「${LIMIT_PHRASE}」と出たときは 1〜10 を行わずに 11 のとおりに`);
  });

  it('L5 は返却を受けたオーケストレーターに人間の判断を受けさせ、L6 は次の L5 へ渡さない', () => {
    const branches = readGuide(LOOP_SECTIONS.path)
      .split('\n')
      .filter((line) => line.includes('- `guard_violation` で') && line.includes('へ渡さず'));

    expect(limitGuides[1]?.handling).toContain('オーケストレーターは人間の判断を受ける');
    expect(branches).toHaveLength(1);
    expect(branches[0]).toContain(`「${LIMIT_PHRASE}」`);
  });
});

describe('readBetween', () => {
  it('始まりから、その後に初めて出る終わりの手前までを返す', () => {
    expect(readBetween('終 始 a 終 b 終', '始', '終')).toBe('始 a ');
  });

  it.each([
    ['始まりが無い', 'a 終'],
    ['終わりが無い', '始 a'],
    ['終わりが始まりの前にしか無い', '終 始 a'],
  ])('%sときは、全体を返さずに空にする', (_label, text) => {
    expect(readBetween(text, '始', '終')).toBe('');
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
