#!/usr/bin/env node
/**
 * check-refs.js — 结构与引用一致性校验
 *
 * 存在的理由：validate-versions.js 只比对版本号字符串，项目曾同时存在
 * 31 处断链与两套编号冲突而它全绿通过。本脚本补上结构断言。
 *
 * 断言组：
 *   1. 引用存在性（error）：SKILL.md / README.md / cross-reference-index.md 中出现的
 *      cases|scenes|personality|monologues|readings|sources|frameworks 路径必须真实存在
 *   2. 编号空间唯一（error）：
 *      - SKILL.md 不得出现 `### Framework N:`（该编号空间属于 frameworks/ 卡片 1-8）
 *      - `### Template N:` 编号须唯一且从 1 连续
 *      - frameworks/ 文件名前缀编号须唯一且从 1 连续
 *   3. 案例标题唯一（error）：`# Case N: X` 之后不得再出现同名的无 `#` 行
 *      （R1 阶段为 warning；R3 批量去重后转 blocking）
 *
 * 用法：
 *   node scripts/check-refs.js                  # 校验项目
 *   node scripts/check-refs.js --scan <file>    # 只校验指定文件的引用（校准用）
 *   node scripts/check-refs.js --selftest       # 用已知坏样本校准检测器本身
 *
 * 校准纪律：本脚本在 --selftest 通过、且在已知坏状态上跑出预期阳性之前，
 * 其"通过"结论不可信。
 */

const fs = require('fs');
const path = require('path');
const os = require('os');

const ROOT = path.resolve(__dirname, '..');

const REF_DIRS = [
  'cases', 'scenes', 'personality', 'monologues',
  'readings', 'sources', 'frameworks',
];

const DEFAULT_SCAN = ['SKILL.md', 'README.md', 'cross-reference-index.md'];

// ---------------------------------------------------------------- 断言组 1

/** 从文本中抽取形如 cases/01-xxx.md 的路径 */
function extractRefs(text) {
  const re = new RegExp(
    `(?<![\\w/.-])((?:${REF_DIRS.join('|')})/[A-Za-z0-9_/.\\-]+\\.(?:md|txt))`,
    'g'
  );
  const out = new Set();
  let m;
  while ((m = re.exec(text)) !== null) out.add(m[1]);
  return [...out];
}

function checkRefs(root, files) {
  const errors = [];
  for (const rel of files) {
    const abs = path.join(root, rel);
    if (!fs.existsSync(abs)) continue;
    const text = fs.readFileSync(abs, 'utf8');
    // 引用按"所在文件所在目录"解析，而非项目根。
    // 依据：v1.8.5 之前的 publish/SKILL.md 中 cases/… 是相对 publish/ 的；
    // 若按根解析，31 处断链会被误判为全部存在（校准阶段实测到的假阴性）。
    // 同类场景：任何子目录内的 md 引用本目录资源时，都必须按本目录解析。
    const baseDir = path.dirname(abs);
    for (const ref of extractRefs(text)) {
      if (!fs.existsSync(path.join(baseDir, ref))) {
        errors.push(`断链: ${rel} → ${ref}（解析基准 ${path.relative(root, baseDir) || '.'}，目标不存在）`);
      }
    }
  }
  return errors;
}

// ---------------------------------------------------------------- 断言组 2

function numberingIssues(root) {
  const errors = [];
  const skill = path.join(root, 'SKILL.md');
  if (!fs.existsSync(skill)) return errors;
  const text = fs.readFileSync(skill, 'utf8');

  // 2a. `### Framework N:` 不得出现在 SKILL.md（编号空间归 frameworks/ 卡片）
  const fw = [...text.matchAll(/^### Framework (\d+):/gm)].map((m) => m[1]);
  if (fw.length) {
    errors.push(
      `编号冲突: SKILL.md 出现 ${fw.length} 处 \`### Framework N:\`（N=${fw.join(',')}），` +
        `与 frameworks/ 卡片编号空间重叠。方法论层应使用 \`### Template N:\``
    );
  }

  // 2b. Template 编号唯一且从 1 连续
  const tpl = [...text.matchAll(/^### Template (\d+):/gm)].map((m) => Number(m[1]));
  if (tpl.length) {
    if (new Set(tpl).size !== tpl.length) {
      errors.push(`编号冲突: Template 编号重复（${tpl.join(',')}）`);
    }
    const sorted = [...tpl].sort((a, b) => a - b);
    for (let i = 0; i < sorted.length; i++) {
      if (sorted[i] !== i + 1) {
        errors.push(`编号断裂: Template 编号应为 1..${sorted.length}，实际 ${sorted.join(',')}`);
        break;
      }
    }
  }

  // 2c. frameworks/ 文件前缀编号唯一且从 1 连续
  const dir = path.join(root, 'frameworks');
  if (fs.existsSync(dir)) {
    const nums = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.md'))
      .map((f) => {
        const m = f.match(/^(\d+)-/);
        return m ? Number(m[1]) : null;
      })
      .filter((n) => n !== null);
    if (new Set(nums).size !== nums.length) {
      errors.push(`编号冲突: frameworks/ 文件名编号重复（${nums.join(',')}）`);
    }
    const sorted = [...nums].sort((a, b) => a - b);
    for (let i = 0; i < sorted.length; i++) {
      if (sorted[i] !== i + 1) {
        errors.push(`编号断裂: frameworks/ 编号应为 1..${sorted.length}，实际 ${sorted.join(',')}`);
        break;
      }
    }
  }

  return errors;
}

// ---------------------------------------------------------------- 断言组 3

function caseTitleIssues(root) {
  const errors = [];
  const dirs = [path.join(root, 'cases'), path.join(root, 'cases', 'reverse')];
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.md'))) {
      const lines = fs
        .readFileSync(path.join(dir, f), 'utf8')
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l.length > 0);
      if (lines.length < 2) continue;
      if (!lines[0].startsWith('# ')) continue;
      const h1 = lines[0].replace(/^#\s+/, '');
      // 前 4 个非空行中若存在与 H1 完全同名的无标题行，即判定重复
      for (let i = 1; i < Math.min(lines.length, 5); i++) {
        if (lines[i] === h1) {
          const rel = path.relative(root, path.join(dir, f));
          errors.push(`标题重复: ${rel} — H1 与第 ${i + 1} 个非空行同文`);
          break;
        }
      }
    }
  }
  return errors;
}

// ---------------------------------------------------------------- 编排

function audit(root, scanFiles = DEFAULT_SCAN) {
  return {
    errors: [...checkRefs(root, scanFiles), ...numberingIssues(root), ...caseTitleIssues(root)],
    warnings: [],
  };
}

function report({ errors, warnings }, label) {
  console.log(`\n${'='.repeat(56)}`);
  console.log(`🔍 check-refs — ${label}`);
  console.log('='.repeat(56));
  if (warnings.length) {
    console.log(`\n⚠️  Warnings (${warnings.length}):`);
    warnings.forEach((w) => console.log(`   ${w}`));
  }
  if (errors.length) {
    console.log(`\n❌ Errors (${errors.length}):`);
    errors.forEach((e) => console.log(`   ${e}`));
    console.log('\n❌ check-refs FAILED\n');
    return 1;
  }
  console.log(`\n✅ check-refs PASSED（0 error，${warnings.length} warning）\n`);
  return 0;
}

// ---------------------------------------------------------------- 自校准

function selftest() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'check-refs-selftest-'));
  const results = [];

  try {
    // 坏样本：断链
    fs.mkdirSync(path.join(tmp, 'cases'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'cases', '01-real.md'), '# Case 1: Real\n\nbody\n');
    fs.writeFileSync(
      path.join(tmp, 'SKILL.md'),
      '# t\n\n见 cases/01-real.md 与 cases/99-ghost.md\n'
    );
    const r1 = checkRefs(tmp, ['SKILL.md']);
    results.push({
      name: '断链检测',
      ok: r1.some((e) => e.includes('99-ghost.md')) && !r1.some((e) => e.includes('01-real.md')),
      detail: r1,
    });

    // 坏样本：编号冲突（Framework 与 frameworks/ 同号）
    fs.mkdirSync(path.join(tmp, 'frameworks'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'frameworks', '02-x.md'), '# 框架2\n');
    fs.appendFileSync(path.join(tmp, 'SKILL.md'), '### Framework 2: Bad\n### Template 1: A\n');
    const r2 = numberingIssues(tmp);
    results.push({
      name: '编号冲突检测',
      ok: r2.some((e) => e.includes('Framework')),
      detail: r2,
    });

    // 坏样本：案例标题重复
    fs.writeFileSync(
      path.join(tmp, 'cases', '02-dup.md'),
      '# Case 2: Dup\n\nCase 2: Dup\n\nbody\n'
    );
    const r3 = caseTitleIssues(tmp);
    results.push({
      name: '标题重复检测',
      ok: r3.some((w) => w.includes('02-dup.md')),
      detail: r3,
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  console.log(`\n${'='.repeat(56)}`);
  console.log('🧪 check-refs --selftest — 检测器自校准');
  console.log('='.repeat(56));
  let failed = 0;
  for (const r of results) {
    console.log(`\n${r.ok ? '✅' : '❌'} ${r.name}: ${r.ok ? '已命中坏样本' : '未能命中坏样本'}`);
    r.detail.forEach((d) => console.log(`     ${d}`));
    if (!r.ok) failed++;
  }
  console.log(
    failed
      ? `\n❌ 自校准失败（${failed} 项）——检测器不可信，先修检测器\n`
      : '\n✅ 自校准通过：三类断言均能在坏样本上触发\n'
  );
  return failed ? 1 : 0;
}

// ---------------------------------------------------------------- 入口

const argv = process.argv.slice(2);

if (argv.includes('--selftest')) {
  process.exit(selftest());
}

const scanIdx = argv.indexOf('--scan');
if (scanIdx !== -1 && argv[scanIdx + 1]) {
  const target = argv[scanIdx + 1];
  process.exit(report({ errors: checkRefs(ROOT, [target]), warnings: [] }, `单文件引用扫描 ${target}`));
}

const { errors, warnings } = audit(ROOT);
process.exit(report({ errors, warnings }, '项目结构校验'));
