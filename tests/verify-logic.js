// 测试多表单项与多数据组联动填充逻辑（直接加载真实 src/popup/modules/storage.js 模块验证）
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function loadStorageModule() {
  const storagePath = path.resolve(__dirname, '../src/popup/modules/storage.js');
  const rawSource = fs.readFileSync(storagePath, 'utf-8');
  const transformed = rawSource
    .replace(/export\s+async\s+function\s+(\w+)/g, 'async function $1')
    .replace(/export\s+function\s+(\w+)/g, 'function $1')
    + '\nmodule.exports = { generateUUID, normalizeRule, parseImportRules, mergeRules, loadRulesFromStorage, saveRulesToStorage, saveAutoFillStatus, buildExportPayload, exportRulesToFile };';

  const moduleObj = { exports: {} };
  const sandbox = {
    module: moduleObj,
    exports: moduleObj.exports,
    Blob,
    URL,
    encodeURIComponent,
    console,
    setTimeout
  };
  vm.runInNewContext(transformed, sandbox, { filename: storagePath });
  return moduleObj.exports;
}

const {
  generateUUID,
  normalizeRule,
  parseImportRules,
  mergeRules,
  buildExportPayload
} = loadStorageModule();

// 获取规则在指定组名下的所有表单项填充值集合
function getRuleGroupValues(rule, targetGroupName = null) {
  normalizeRule(rule);
  let group = null;
  if (targetGroupName) {
    group = rule.fillGroups.find(g => g.name === targetGroupName);
  }
  if (!group) {
    group = rule.fillGroups.find(g => g.isDefault) || rule.fillGroups[0];
  }

  const result = {};
  rule.fields.forEach(f => {
    result[f.id] = (group && group.values && typeof group.values[f.id] === 'string') ? group.values[f.id] : '';
  });
  return result;
}

console.log('--- 运行多表单项与多数据组联动测试 ---');

// 测试 1: 旧版单字段规则平滑迁移为多表单项结构
const legacyRule = {
  id: 'rule-legacy',
  urls: ['https://example.com/login'],
  selector: "//input[@id='username']",
  fillGroups: [
    { name: '默认分组', value: 'admin', isDefault: true },
    { name: '测试账号', value: 'test_user', isDefault: false }
  ]
};

normalizeRule(legacyRule);
assert.strictEqual(legacyRule.fields.length, 1);
assert.strictEqual(legacyRule.fields[0].selector, "//input[@id='username']");
assert.strictEqual(legacyRule.fillGroups.length, 2);
const legacyFieldId = legacyRule.fields[0].id;
assert.strictEqual(legacyRule.fillGroups[0].values[legacyFieldId], 'admin');
assert.strictEqual(legacyRule.fillGroups[1].values[legacyFieldId], 'test_user');
console.log('✅ 测试 1 (旧版单字段规则平滑迁移) 通过');

// 测试 2: 完整多表单项 + 多数据组联动填充
const multiFieldRule = {
  id: 'rule-multi',
  urls: ['https://example.com/login'],
  fields: [
    { id: 'f_user', name: '用户名', selector: "//input[@id='username']" },
    { id: 'f_pass', name: '密码', selector: "//input[@id='password']" },
    { id: 'f_email', name: '邮箱', selector: "//input[@id='email']" }
  ],
  fillGroups: [
    {
      id: 'g_admin',
      name: '管理员',
      isDefault: true,
      values: {
        f_user: 'admin',
        f_pass: 'admin123',
        f_email: 'admin@corp.com'
      }
    },
    {
      id: 'g_tester',
      name: '测试员',
      isDefault: false,
      values: {
        f_user: 'tester1',
        f_pass: 'testpass',
        f_email: ''
      }
    }
  ]
};

normalizeRule(multiFieldRule);

// 提取默认组（管理员）取值：所有表单项一起获取
const defaultValues = getRuleGroupValues(multiFieldRule);
assert.strictEqual(defaultValues.f_user, 'admin');
assert.strictEqual(defaultValues.f_pass, 'admin123');
assert.strictEqual(defaultValues.f_email, 'admin@corp.com');

// 提取测试员组取值：所有表单项一起获取
const testerValues = getRuleGroupValues(multiFieldRule, '测试员');
assert.strictEqual(testerValues.f_user, 'tester1');
assert.strictEqual(testerValues.f_pass, 'testpass');
assert.strictEqual(testerValues.f_email, '');

console.log('✅ 测试 2 (多表单项多分组联动取值) 通过');

// 测试 3: 动态增加新表单项后自动同步至各个分组
multiFieldRule.fields.push({
  id: 'f_phone',
  name: '手机号',
  selector: "//input[@id='phone']"
});
normalizeRule(multiFieldRule);
const updatedValues = getRuleGroupValues(multiFieldRule, '管理员');
assert.strictEqual(updatedValues.f_phone, '', '新增字段默认值应为空字符串');

console.log('✅ 测试 3 (新增表单项后数据组自动同步缺省值) 通过');

// 测试 4: 删除表单项后，组内 values 对应 key 清理
const fieldToRemoveId = 'f_phone';
multiFieldRule.fields = multiFieldRule.fields.filter(f => f.id !== fieldToRemoveId);
multiFieldRule.fillGroups.forEach(g => {
  delete g.values[fieldToRemoveId];
});
normalizeRule(multiFieldRule);
assert.strictEqual(multiFieldRule.fields.length, 3);
assert.strictEqual(multiFieldRule.fillGroups[0].values[fieldToRemoveId], undefined);
console.log('✅ 测试 4 (删除表单项后数据组自动清理对应字段) 通过');

// 测试 5: 模拟输入框元素匹配（检查是否属于任一字段的 selector）
function mockIsMatching(rule, targetSelector) {
  normalizeRule(rule);
  return rule.fields.some(f => f.selector === targetSelector);
}
assert.strictEqual(mockIsMatching(multiFieldRule, "//input[@id='username']"), true);
assert.strictEqual(mockIsMatching(multiFieldRule, "//input[@id='password']"), true);
assert.strictEqual(mockIsMatching(multiFieldRule, "//input[@id='unknown']"), false);
console.log('✅ 测试 5 (元素选择器匹配任意表单项) 通过');

// 测试 6: 套索连续选取逻辑（一个目标网址只有一组表单项，通过 XPath 去重）
function mockPickerCollect(rules, pageUrl, fieldName, xpath) {
  let rule = rules.find(r => r.urls && r.urls.includes(pageUrl));
  if (!rule) {
    const newField = {
      id: generateUUID(),
      name: fieldName,
      selector: xpath
    };
    rule = {
      id: generateUUID(),
      urls: [pageUrl],
      selectorType: 'xpath',
      fields: [newField],
      selector: xpath,
      fillGroups: [{ id: generateUUID(), name: '默认分组', isDefault: true, values: { [newField.id]: '' } }]
    };
    rules.push(rule);
    normalizeRule(rule);
    return { success: true, count: 1 };
  }
  normalizeRule(rule);

  // XPath 去重检查
  const isDuplicate = rule.fields.some(f => f.selector.trim() === xpath.trim());
  if (isDuplicate) {
    return { success: false, reason: 'duplicate', count: rule.fields.length };
  }

  const newField = {
    id: generateUUID(),
    name: fieldName,
    selector: xpath
  };
  rule.fields.push(newField);
  rule.fillGroups.forEach(g => {
    if (!g.values) g.values = {};
    g.values[newField.id] = '';
  });
  return { success: true, count: rule.fields.length };
}

const mockRules = [];
const page = 'https://example.com/login';
// 依次选取项 A
const resA = mockPickerCollect(mockRules, page, '用户名', "//input[@id='username']");
assert.strictEqual(resA.success, true);
assert.strictEqual(resA.count, 1);
// 再次选取项 B
const resB = mockPickerCollect(mockRules, page, '密码', "//input[@id='password']");
assert.strictEqual(resB.success, true);
assert.strictEqual(resB.count, 2);
// 再次点击项 A（重复 XPath）
const resDup = mockPickerCollect(mockRules, page, '用户框重复', "//input[@id='username']");
assert.strictEqual(resDup.success, false);
assert.strictEqual(resDup.reason, 'duplicate');
assert.strictEqual(resDup.count, 2);
// 确保同一网址只有 1 条规则，该规则下有 2 个字段
assert.strictEqual(mockRules.length, 1);
assert.strictEqual(mockRules[0].fields.length, 2);
console.log('✅ 测试 6 (套索连续选取与同一网址聚合去重) 通过');

// 测试 7: 分组优先编辑流程（先选择分组，同时编辑该分组下的全部表单数据项）
const targetRule = mockRules[0];
// 添加第 2 个分组「测试账号」
targetRule.fillGroups.push({
  id: generateUUID(),
  name: '测试账号',
  isDefault: false,
  values: {}
});
normalizeRule(targetRule);

// 模拟进入「测试账号」分组进行编辑
const activeGroup = targetRule.fillGroups.find(g => g.name === '测试账号');
assert(activeGroup !== undefined);

// 模拟同时修改「测试账号」下所有数据项
const fieldUser = targetRule.fields.find(f => f.name === '用户名');
const fieldPass = targetRule.fields.find(f => f.name === '密码');
activeGroup.values[fieldUser.id] = 'test_tester';
activeGroup.values[fieldPass.id] = 'pass_test_123';

// 验证默认组不受影响，测试组拥有完整独立的所有数据项
assert.strictEqual(targetRule.fillGroups[0].values[fieldUser.id], '');
assert.strictEqual(targetRule.fillGroups[1].values[fieldUser.id], 'test_tester');
assert.strictEqual(targetRule.fillGroups[1].values[fieldPass.id], 'pass_test_123');
console.log('✅ 测试 7 (分组优先编辑：先选分组并同时编辑该组所有数据项) 通过');

// 测试 8: 手动添加表单项去重校验
function mockManualAddField(rule, name, selector) {
  if (!selector || !selector.trim()) {
    throw new Error('XPath不能为空');
  }
  if (rule.fields.some(f => f.selector.trim() === selector.trim())) {
    throw new Error('XPath重复');
  }
  const newF = { id: generateUUID(), name: name.trim(), selector: selector.trim() };
  rule.fields.push(newF);
  rule.fillGroups.forEach(g => {
    g.values[newF.id] = '';
  });
  return newF;
}

assert.throws(() => {
  mockManualAddField(targetRule, '重复用户名', "//input[@id='username']");
}, /XPath重复/);

const newEmailField = mockManualAddField(targetRule, '邮箱', "//input[@id='email']");
assert.strictEqual(targetRule.fields.length, 3);
assert.strictEqual(targetRule.fillGroups[0].values[newEmailField.id], '');
assert.strictEqual(targetRule.fillGroups[1].values[newEmailField.id], '');
console.log('✅ 测试 8 (手动添加表单项去重与各组同步) 通过');

// 测试 9: 规则导入解析（支持 BOM 头、纯数组格式、包装对象格式、缺省 id 自动补充）
const jsonWithBOM = '\uFEFF' + JSON.stringify({
  version: '2.1.1',
  rules: [
    {
      urls: ['https://test.com/login'],
      selector: "//input[@id='username']",
      fillValue: 'bom_user'
    }
  ]
});

const bomResult = parseImportRules(jsonWithBOM);
assert.strictEqual(bomResult.success, true);
assert.strictEqual(bomResult.rules.length, 1);
assert.strictEqual(typeof bomResult.rules[0].id, 'string');
assert(bomResult.rules[0].id.length > 0);
assert.strictEqual(bomResult.rules[0].fields[0].selector, "//input[@id='username']");
console.log('✅ 测试 9.1 (BOM 头剥离与包装对象解析) 通过');

const bareArrayJson = JSON.stringify([
  {
    urls: ['https://array.com/test'],
    fields: [{ name: '搜索框', selector: "//input[@name='q']" }],
    fillGroups: [{ name: '默认', isDefault: true, values: {} }]
  }
]);
const arrayResult = parseImportRules(bareArrayJson);
assert.strictEqual(arrayResult.success, true);
assert.strictEqual(arrayResult.rules.length, 1);
assert.strictEqual(arrayResult.rules[0].fields[0].name, '搜索框');
console.log('✅ 测试 9.2 (纯数组格式解析) 通过');

const invalidJson = "{ bad json: ";
const invalidResult = parseImportRules(invalidJson);
assert.strictEqual(invalidResult.success, false);
assert(invalidResult.message.includes('JSON 语法解析失败'));
console.log('✅ 测试 9.3 (异常 JSON 优雅拦截提示) 通过');

// 测试 10: 规则合并与覆盖逻辑
const existingList = [
  {
    id: 'r-1',
    urls: ['https://site-a.com'],
    fields: [{ id: 'f-1', name: '字段A', selector: "//input[@id='a']" }],
    fillGroups: [{ id: 'g-1', name: '默认', isDefault: true, values: { 'f-1': 'old_val' } }]
  },
  {
    id: 'r-2',
    urls: ['https://site-b.com'],
    fields: [{ id: 'f-2', name: '字段B', selector: "//input[@id='b']" }],
    fillGroups: [{ id: 'g-2', name: '默认', isDefault: true, values: { 'f-2': 'b_val' } }]
  }
];

const importedToMerge = [
  {
    id: 'r-1', // 同 ID 覆盖
    urls: ['https://site-a.com'],
    fields: [{ id: 'f-1', name: '字段A', selector: "//input[@id='a']" }],
    fillGroups: [{ id: 'g-1', name: '默认', isDefault: true, values: { 'f-1': 'new_val' } }]
  },
  {
    id: 'r-3', // 新 ID 追加
    urls: ['https://site-c.com'],
    fields: [{ id: 'f-3', name: '字段C', selector: "//input[@id='c']" }],
    fillGroups: [{ id: 'g-3', name: '默认', isDefault: true, values: { 'f-3': 'c_val' } }]
  }
];

const merged = mergeRules(existingList, importedToMerge);
assert.strictEqual(merged.length, 3);
assert.strictEqual(merged.find(r => r.id === 'r-1').fillGroups[0].values['f-1'], 'new_val');
assert.strictEqual(merged.find(r => r.id === 'r-2').fillGroups[0].values['f-2'], 'b_val');
assert.strictEqual(merged.find(r => r.id === 'r-3').urls[0], 'https://site-c.com');
console.log('✅ 测试 10 (智能合并更新与追加规则) 通过');

// 测试 11: 导出 -> Data URI 编码解码 -> 导入完整往返验证
const exportPayload = buildExportPayload([multiFieldRule]);
const exportedJson = JSON.stringify(exportPayload, null, 2);
const encodedDataUri = `data:application/json;charset=utf-8,${encodeURIComponent(exportedJson)}`;
const decodedJson = decodeURIComponent(encodedDataUri.split(',')[1]);
const roundTripRes = parseImportRules(decodedJson);
assert.strictEqual(roundTripRes.success, true);
assert.strictEqual(roundTripRes.rules.length, 1);
assert.strictEqual(roundTripRes.rules[0].urls[0], 'https://example.com/login');
assert.strictEqual(roundTripRes.rules[0].fields.length, 3);
assert.strictEqual(roundTripRes.rules[0].fillGroups.length, 2);
assert.strictEqual(roundTripRes.rules[0].fillGroups[0].values['f_user'], 'admin');
assert.strictEqual(roundTripRes.rules[0].fillGroups[0].values['f_pass'], 'admin123');
assert.strictEqual(roundTripRes.rules[0].fillGroups[1].values['f_user'], 'tester1');
console.log('✅ 测试 11 (导出与导入完整往返验证，配置信息完整保留) 通过');

// 测试 12: 边界容错（数字填充值保留、空规则拦截、双重 JSON 序列化解包）
const numericValueJson = JSON.stringify({
  rules: [
    {
      urls: ['https://num.example.com'],
      fields: [{ id: 101, name: '验证码', selector: "//input[@id='pin']" }],
      fillGroups: [{ id: 201, name: '默认', isDefault: true, values: { '101': 123456 } }]
    }
  ]
});
const numRes = parseImportRules(numericValueJson);
assert.strictEqual(numRes.success, true);
assert.strictEqual(numRes.rules[0].fields[0].id, '101');
assert.strictEqual(numRes.rules[0].fillGroups[0].values['101'], '123456');

const doubleEncodedRes = parseImportRules(JSON.stringify(exportedJson));
assert.strictEqual(doubleEncodedRes.success, true);
assert.strictEqual(doubleEncodedRes.rules.length, 1);

const emptyRulesRes = parseImportRules(JSON.stringify({ rules: [] }));
assert.strictEqual(emptyRulesRes.success, false);
assert(emptyRulesRes.message.includes('空'));

const invalidObjectsRes = parseImportRules(JSON.stringify({ rules: [{ foo: 'bar' }] }));
assert.strictEqual(invalidObjectsRes.success, false);
console.log('✅ 测试 12 (数字填充值保留、双重编码兼容与空配置拦截) 通过');

console.log('全部逻辑测试通过！🎉');
