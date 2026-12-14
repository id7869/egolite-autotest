#!/usr/bin/env node
/**
 * S0 冒烟：用 StepIR 驱动 ego 跑一个最小业务流。
 *
 * 自带本地夹具站点（零依赖 Node 静态服务器，随机端口），无需预先启动服务、无需 Python。
 * 运行：node scripts/smoke-e2e.mjs
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { executeSteps } from '../src/ego/execute.mjs';
import { startFixtureSite } from './lib/fixture-site.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const site = await startFixtureSite({ root: path.join(HERE, '..', 'tests', 'fixtures', 'site'), port: 0 });

try {
  const steps = [
    {
      id: 's1',
      action: 'goto',
      url: `${site.url}/app.html`,
      intent: '打开资信开户申请页面',
    },
    {
      id: 's2',
      action: 'fill',
      target: { by: 'label', text: '用户名' },
      value: '示例客户',
      intent: '在用户名输入示例客户',
    },
    {
      id: 's3',
      action: 'click',
      target: { by: 'role', role: 'button', name: '提交' },
      intent: '点击查询按钮',
    },
    {
      id: 's4',
      action: 'assert',
      target: { by: 'css', selector: '#status' },
      assert: { kind: 'text', expected: '已提交' },
      intent: '断言提交状态',
    },
    {
      id: 's5',
      action: 'assert',
      target: { by: 'row', table: '#grid', keyColumn: 0, key: '缺省账户', actionBy: 'css', selector: 'td:nth-child(2)' },
      assert: { kind: 'row', column: 1, expected: '20000' },
      intent: '断言缺省账户行额度为 20000',
    },
  ];

  const result = await executeSteps(steps, { spaceName: 'smoke-nl-ego' });
  console.log(JSON.stringify(result, null, 2));
  if (result.data?.failed) process.exitCode = 1;
} finally {
  await site.close();
}
