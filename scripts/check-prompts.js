#!/usr/bin/env node
/**
 * check-prompts.js — 测试用例集（内容型项目的回归套件）校验
 *
 * 存在的理由：test-prompts.json 曾同时存在两个问题而无人察觉——
 *   1. /machia-w 与 /machia-e 两个模式零用例（四个模式里两个没有回归保护）
 *   2. 8 条用例的 lang 字段填成了 dialogue/analysis/any（合法值只有 zh/en）
 * 用例集是 Agent 型项目唯一可自动化的回归手段，它本身也需要门禁。
 *
 * 断言组：
 *   1. 字段完整性：id / type / lang / prompt 必填
 *   2. 取值合法性：type ∈ {should_trigger, should_not_trigger, edge_case}；lang ∈ {zh, en}
 *   3. id 唯一
 *   4. 模式覆盖：/machia、/machia-a、/machia-w、/machia-e 每个模式至少出现在
 *      1 条非 should_not_trigger 用例中
 *   5. 负样本占比：should_not_trigger ≥ 20%
 *
 * 用法：
 *   node scripts/check-prompts.js                # 校验 test-prompts.json
 *   node scripts/check-prompts.js --selftest     # 用已知坏样本校准检测器本身
 */

const fs = require('fs');
const path = require('path');
const os = require('os');

const ROOT = path.resolve(__dirname, '..');
const TARGET = path.join(ROOT, 'test-prompts.json');

const TYPES = ['should_trigger', 'should_not_trigger', 'edge_case'];
const LANGS = ['zh', 'en'];
const MODES = ['/machia', '/machia-a', '/machia-w', '/machia-e'];
const REQUIRED = ['id', 'type', 'lang', 'prompt'];

/** 从 prompt 中抽取精确的模式标记（/machia 不得吞掉 /machia-w） */
function modesIn(prompt) {
  const found = new Set();
  const re = /\/machia(?:-[aew])?(?![\w-])/g;
  let m;
  while ((m = re.exec(String(prompt))) !== null) found.add(m[0]);
  return found;
}

function audit(data) {
  const errors = [];
  const cases = Array.isArray(data?.test_cases) ? data.test_cases : null;

  if (!cases) {
    return { errors: ['顶层缺少 test_cases 数组'], stats: null };
  }

  // 1 + 2. 字段与取值
  const ids = new Set();
  cases.forEach((t, i) => {
    const where = `#${i + 1}${t && t.id ? `(${t.id})` : ''}`;
    for (const k of REQUIRED) {
      if (t[k] === undefined || t[k] === null || String(t[k]).trim() === '') {
        errors.push(`字段缺失: ${where} 缺少 ${k}`);
      }
    }
    if (t.type && !TYPES.includes(t.type)) {
      errors.push(`非法 type: ${where} type="${t.type}"，合法值 ${TYPES.join(' / ')}`);
    }
    if (t.lang && !LANGS.includes(t.lang)) {
      errors.push(
        `非法 lang: ${where} lang="${t.lang}"，合法值 ${LANGS.join(' / ')}` +
          (['dialogue', 'analysis', 'writing', 'eastern'].includes(t.lang)
            ? '（该值疑似误填模式名，应填语言）'
            : '')
      );
    }
    // 3. id 唯一
    if (t.id) {
      if (ids.has(t.id)) errors.push(`id 重复: ${t.id}`);
      ids.add(t.id);
    }
  });

  // 4. 模式覆盖（排除负样本，负样本本就该不触发）
  const positive = cases.filter((t) => t.type !== 'should_not_trigger');
  const cover = {};
  MODES.forEach((m) => (cover[m] = 0));
  positive.forEach((t) => {
    modesIn(t.prompt).forEach((m) => {
      if (cover[m] !== undefined) cover[m] += 1;
    });
  });
  for (const m of MODES) {
    if (cover[m] === 0) {
      errors.push(`模式零覆盖: ${m} 没有任何应触发/边界用例`);
    }
  }

  // 5. 负样本占比
  const neg = cases.filter((t) => t.type === 'should_not_trigger').length;
  const ratio = cases.length ? neg / cases.length : 0;
  if (ratio < 0.2) {
    errors.push(
      `负样本不足: should_not_trigger ${neg}/${cases.length} = ${(ratio * 100).toFixed(1)}%，下限 20%`
    );
  }

  return {
    errors,
    stats: {
      total: cases.length,
      byType: TYPES.reduce((a, t) => ((a[t] = cases.filter((c) => c.type === t).length), a), {}),
      cover,
      negRatio: ratio,
    },
  };
}

function report({ errors, stats }, label) {
  console.log(`\n${'='.repeat(56)}`);
  console.log(`🔍 check-prompts — ${label}`);
  console.log('='.repeat(56));
  if (stats) {
    console.log(
      `\n用例 ${stats.total} 条 | ` +
        TYPES.map((t) => `${t} ${stats.byType[t]}`).join(' / ') +
        ` | 负样本 ${(stats.negRatio * 100).toFixed(1)}%`
    );
    console.log(
      '模式覆盖: ' + MODES.map((m) => `${m}=${stats.cover[m]}`).join('  ')
    );
  }
  if (errors.length) {
    console.log(`\n❌ Errors (${errors.length}):`);
    errors.forEach((e) => console.log(`   ${e}`));
    console.log('\n❌ check-prompts FAILED\n');
    return 1;
  }
  console.log('\n✅ check-prompts PASSED\n');
  return 0;
}

function selftest() {
  const results = [];

  // 坏样本 1：lang 误填模式名 + 缺字段
  results.push({
    name: '非法 lang / 字段缺失',
    expect: (r) => r.errors.some((e) => e.includes('非法 lang')) &&
                  r.errors.some((e) => e.includes('字段缺失')),
    actual: audit({
      test_cases: [
        { id: 'a', type: 'should_trigger', lang: 'dialogue', prompt: '/machia x' },
        { id: 'b', type: 'should_trigger', lang: 'zh' },
      ],
    }),
  });

  // 坏样本 2：模式零覆盖（只写 /machia 与 /machia-a）
  const few = [];
  for (let i = 0; i < 5; i++) {
    few.push({ id: `p${i}`, type: 'should_trigger', lang: 'zh', prompt: '/machia 问题' });
  }
  few.push({ id: 'n0', type: 'should_not_trigger', lang: 'zh', prompt: '/machia-a 不该触发' });
  results.push({
    name: '模式零覆盖',
    expect: (r) => r.errors.some((e) => e.includes('模式零覆盖: /machia-w')),
    actual: audit({ test_cases: few }),
  });

  // 坏样本 3：负样本占比不足
  const noNeg = [];
  for (let i = 0; i < 10; i++) {
    noNeg.push({ id: `q${i}`, type: 'should_trigger', lang: 'zh', prompt: mode(i) });
  }
  noNeg.push({ id: 'q-neg', type: 'should_not_trigger', lang: 'en', prompt: 'weather?' });
  results.push({
    name: '负样本不足',
    expect: (r) => r.errors.some((e) => e.includes('负样本不足')),
    actual: audit({ test_cases: noNeg }),
  });

  // 坏样本 4：id 重复 + 非法 type
  results.push({
    name: 'id 重复 / 非法 type',
    expect: (r) => r.errors.some((e) => e.includes('id 重复')) &&
                  r.errors.some((e) => e.includes('非法 type')),
    actual: audit({
      test_cases: [
        { id: 'dup', type: 'should_trigger', lang: 'zh', prompt: '/machia a' },
        { id: 'dup', type: 'bogus_type', lang: 'en', prompt: 'b' },
        { id: 'z1', type: 'should_not_trigger', lang: 'zh', prompt: 'c' },
      ],
    }),
  });

  function mode(i) {
    return MODES[i % MODES.length] + ' 问题';
  }

  console.log(`\n${'='.repeat(56)}`);
  console.log('🧪 check-prompts --selftest — 检测器自校准');
  console.log('='.repeat(56));
  let failed = 0;
  for (const r of results) {
    const ok = r.expect(r.actual);
    console.log(`\n${ok ? '✅' : '❌'} ${r.name}: ${ok ? '已命中坏样本' : '未能命中坏样本'}`);
    r.actual.errors.slice(0, 3).forEach((e) => console.log(`     ${e}`));
    if (!ok) failed++;
  }
  console.log(
    failed
      ? `\n❌ 自校准失败（${failed} 项）——检测器不可信，先修检测器\n`
      : '\n✅ 自校准通过：四类断言均能在坏样本上触发\n'
  );
  return failed ? 1 : 0;
}

const argv = process.argv.slice(2);
if (argv.includes('--selftest')) process.exit(selftest());

if (!fs.existsSync(TARGET)) {
  console.error(`❌ 找不到 ${path.relative(process.cwd(), TARGET)}`);
  process.exit(1);
}

let data;
try {
  data = JSON.parse(fs.readFileSync(TARGET, 'utf8'));
} catch (e) {
  console.error(`❌ test-prompts.json 解析失败: ${e.message}`);
  process.exit(1);
}

process.exit(report(audit(data), '测试用例集校验'));
