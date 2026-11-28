const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const request = require('supertest');
const { DatabaseClient } = require('../src/db/database');
const { createApp } = require('../src/app');

let app;
let database;
let tempDir;

function payload(response) {
  return response.body.data;
}

function mcpResult(response) {
  const message = response.headers['content-type'].includes('text/event-stream')
    ? JSON.parse(response.text.match(/^data: (.+)$/m)[1])
    : response.body;
  return message.result;
}

async function callMcpTool(name, args, id = 100) {
  const response = await request(app.server)
    .post('/mcp')
    .set('accept', 'application/json, text/event-stream')
    .send({
      jsonrpc: '2.0',
      id,
      method: 'tools/call',
      params: { name, arguments: args },
    })
    .expect(200);
  const result = mcpResult(response);
  assert.equal(result.isError, undefined, result.content?.[0]?.text);
  return result.structuredContent;
}

test.before(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'financial-api-'));
  database = new DatabaseClient({ filename: path.join(tempDir, 'test.sqlite') });
  database.migrate();
  app = createApp({ database, logger: false });
  await app.ready();
});

test.after(async () => {
  await app.close();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

test('health check', async () => {
  const response = await request(app.server).get('/api/v1/health').expect(200);
  assert.equal(response.body.status, 'ok');
});

test('MCP expõe ferramentas de consulta em /mcp', async () => {
  const initialize = await request(app.server)
    .post('/mcp')
    .set('accept', 'application/json, text/event-stream')
    .send({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'api-test', version: '1.0.0' },
      },
    })
    .expect(200);

  assert.equal(mcpResult(initialize).serverInfo.name, 'financial-api');

  const tools = await request(app.server)
    .post('/mcp')
    .set('accept', 'application/json, text/event-stream')
    .send({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
    .expect(200);
  const listedTools = mcpResult(tools).tools;

  assert.deepEqual(
    listedTools.map((tool) => tool.name),
    [
      'get_api_health',
      'create_account',
      'list_accounts',
      'get_account',
      'update_account',
      'create_user',
      'list_users',
      'get_user',
      'get_user_by_chat_id',
      'update_user',
      'delete_user',
      'create_ambient',
      'list_ambients',
      'get_ambient',
      'update_ambient',
      'create_transaction',
      'list_transactions',
      'get_transaction',
      'update_transaction',
      'delete_transaction',
      'create_transfer',
      'get_transfer',
      'update_transfer',
      'delete_transfer',
      'get_financial_summary',
      'get_expenses_by_category',
      'get_cash_flow',
    ],
  );
  for (const toolName of [
    'create_transaction',
    'update_transaction',
    'create_transfer',
    'update_transfer',
  ]) {
    const amountSchema = listedTools.find((tool) => tool.name === toolName)
      .inputSchema.properties.amountCents;
    assert.equal(amountSchema.minimum, 1);
    assert.equal('exclusiveMinimum' in amountSchema, false);
  }

  const ambient = await callMcpTool('create_ambient', {
    name: 'Ambiente MCP',
    type: 'standart',
  }, 3);
  assert.ok(ambient.id);

  const account = await callMcpTool('create_account', {
    ambientId: ambient.id,
    name: 'Conta MCP',
    type: 'checking',
  }, 4);
  const accounts = await callMcpTool('list_accounts', { ambientId: ambient.id }, 5);
  assert.deepEqual(accounts.data.map((item) => item.id), [account.id]);
  assert.equal((await callMcpTool('get_account', { id: account.id, ambientId: ambient.id }, 6)).id, account.id);
  assert.equal((await callMcpTool('update_account', {
    id: account.id,
    ambientId: ambient.id,
    name: 'Conta MCP atualizada',
  }, 15)).name, 'Conta MCP atualizada');

  const user = await callMcpTool('create_user', {
    name: 'Usuário MCP',
    ambientId: ambient.id,
    chat_id: 'mcp-chat',
  }, 7);
  assert.equal((await callMcpTool('get_user_by_chat_id', {
    chat_id: 'mcp-chat',
    ambientId: ambient.id,
  }, 8)).id, user.id);
  assert.equal((await callMcpTool('update_user', {
    id: user.id,
    ambientId: ambient.id,
    name: 'Usuário MCP atualizado',
  }, 16)).name, 'Usuário MCP atualizado');
  assert.deepEqual((await callMcpTool('list_users', { ambientId: ambient.id }, 9)).data.map((item) => item.id), [user.id]);

  assert.equal((await callMcpTool('update_ambient', {
    ambientId: ambient.id,
    name: 'Ambiente MCP atualizado',
  }, 17)).name, 'Ambiente MCP atualizado');
  assert.equal((await callMcpTool('get_ambient', { ambientId: ambient.id }, 18)).name, 'Ambiente MCP atualizado');
  assert.equal((await callMcpTool('list_ambients', { ambientId: ambient.id }, 19)).data[0].id, ambient.id);

  const transaction = await callMcpTool('create_transaction', {
    accountId: account.id,
    ambientId: ambient.id,
    type: 'income',
    amountCents: 500,
    occurredOn: '2026-10-01',
  }, 10);
  assert.equal((await callMcpTool('get_transaction', {
    id: transaction.id,
    ambientId: ambient.id,
  }, 11)).id, transaction.id);
  assert.equal((await callMcpTool('update_transaction', {
    id: transaction.id,
    ambientId: ambient.id,
    description: 'Lançamento atualizado',
  }, 20)).description, 'Lançamento atualizado');
  const summary = await callMcpTool('get_financial_summary', { ambientId: ambient.id }, 12);
  assert.equal(summary.transactionCount, 1);
  assert.equal(summary.incomeCents, 500);
  assert.deepEqual((await callMcpTool('get_expenses_by_category', {
    ambientId: ambient.id,
  }, 28)).data, []);
  assert.equal((await callMcpTool('get_cash_flow', {
    ambientId: ambient.id,
    groupBy: 'day',
  }, 29)).data[0].incomeCents, 500);

  const secondAccount = await callMcpTool('create_account', {
    ambientId: ambient.id,
    name: 'Segunda conta MCP',
    type: 'savings',
  }, 21);
  const transfer = await callMcpTool('create_transfer', {
    ambientId: ambient.id,
    fromAccountId: account.id,
    toAccountId: secondAccount.id,
    amountCents: 200,
    occurredOn: '2026-10-02',
  }, 22);
  assert.equal((await callMcpTool('get_transfer', {
    transferId: transfer.transferId,
    ambientId: ambient.id,
  }, 23)).amountCents, 200);
  assert.equal((await callMcpTool('update_transfer', {
    transferId: transfer.transferId,
    ambientId: ambient.id,
    amountCents: 250,
  }, 24)).amountCents, 250);
  assert.equal((await callMcpTool('delete_transfer', {
    transferId: transfer.transferId,
    ambientId: ambient.id,
  }, 25)).deleted, true);
  assert.equal((await callMcpTool('delete_transaction', {
    id: transaction.id,
    ambientId: ambient.id,
  }, 26)).deleted, true);
  assert.equal((await callMcpTool('delete_user', {
    id: user.id,
    ambientId: ambient.id,
  }, 27)).deleted, true);

  const otherAmbient = await callMcpTool('create_ambient', {
    name: 'Outro ambiente MCP',
    type: 'standart',
  }, 13);
  const crossScope = await request(app.server)
    .post('/mcp')
    .set('accept', 'application/json, text/event-stream')
    .send({
      jsonrpc: '2.0',
      id: 14,
      method: 'tools/call',
      params: { name: 'get_account', arguments: { id: account.id, ambientId: otherAmbient.id } },
    })
    .expect(200);
  assert.equal(mcpResult(crossScope).isError, true);
});

test('migra painel antigo para users e ambient sem perder relacionamentos', () => {
  const filename = path.join(tempDir, 'legacy.sqlite');
  const legacy = new DatabaseClient({ filename });
  legacy.db.exec(fs.readFileSync(path.join(__dirname, '../migrations/001_initial.sql'), 'utf8'));
  legacy.db.prepare('INSERT INTO schema_migrations (id) VALUES (?)').run('001_initial.sql');
  legacy.db.prepare(`
    INSERT INTO painel (id, name, type, active, num_tel, chat_id)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run('legacy-user', 'Usuário antigo', 'vip', 1, '55110000', 'chat-legacy');
  legacy.db.prepare(`
    INSERT INTO accounts (id, name, type, painel_id) VALUES (?, ?, ?, ?)
  `).run('legacy-account', 'Conta antiga', 'checking', 'legacy-user');
  legacy.db.prepare(`
    INSERT INTO transactions (id, account_id, type, amount_cents, occurred_on, painel_id)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run('legacy-transaction', 'legacy-account', 'income', 100, '2026-10-01', 'legacy-user');
  legacy.close();

  const upgraded = new DatabaseClient({ filename });
  upgraded.migrate();
  assert.equal(upgraded.db.prepare('SELECT ambient_id FROM users WHERE id = ?').get('legacy-user').ambient_id, 'legacy-user');
  assert.equal(upgraded.db.prepare('SELECT type FROM ambient WHERE id = ?').get('legacy-user').type, 'vip');
  assert.equal(upgraded.db.prepare('SELECT ambient_id FROM accounts WHERE id = ?').get('legacy-account').ambient_id, 'legacy-user');
  assert.equal(upgraded.db.prepare('SELECT ambient_id FROM transactions WHERE id = ?').get('legacy-transaction').ambient_id, 'legacy-user');
  assert.ok(upgraded.db.pragma('foreign_key_list(accounts)').some((foreignKey) => foreignKey.table === 'ambient'));
  assert.ok(upgraded.db.pragma('foreign_key_list(transactions)').some((foreignKey) => foreignKey.table === 'ambient'));
  assert.deepEqual(upgraded.db.pragma('foreign_key_check'), []);
  upgraded.close();
});

test('associa contas e transações ao ambient e filtra por ambientId', async () => {
  const ambient = payload(await request(app.server)
    .post('/api/v1/ambient')
    .send({ name: 'Ambiente integração', type: 'standart', datepayment: '2026-10-15' })
    .expect(201));
  assert.equal(ambient.active, true);
  assert.equal(ambient.datepayment, '2026-10-15');

  const user = payload(await request(app.server)
    .post('/api/v1/users')
    .send({ name: 'Usuário integração', ambientId: ambient.id, num_tel: '5511999999999', chat_id: 'chat-1' })
    .expect(201));
  assert.equal(user.ambientId, ambient.id);
  assert.equal(user.active, true);

  const ambientList = await request(app.server)
    .get('/api/v1/ambient')
    .expect(200);
  const listedAmbient = ambientList.body.data.find((item) => item.id === ambient.id);
  assert.deepEqual(listedAmbient.users.map((listedUser) => listedUser.id), [user.id]);

  const userById = await request(app.server)
    .get(`/api/v1/users/${user.id}`)
    .expect(200);
  assert.equal(userById.body.data.active, true);

  const userByChatId = await request(app.server)
    .get('/api/v1/users/chat/chat-1')
    .expect(200);
  assert.deepEqual(userByChatId.body.data, user);

  const missingUser = await request(app.server)
    .get('/api/v1/users/chat/chat-ausente')
    .expect(404);
  assert.equal(missingUser.body.error.code, 'USER_NOT_FOUND');

  const account = payload(await request(app.server)
    .post('/api/v1/accounts')
    .send({ name: 'Conta do ambiente', type: 'checking', ambientId: ambient.id })
    .expect(201));
  assert.equal(account.ambientId, ambient.id);

  const transaction = payload(await request(app.server)
    .post('/api/v1/transactions')
    .send({
      accountId: account.id,
      ambientId: ambient.id,
      type: 'income',
      amountCents: 5000,
      occurredOn: '2026-08-20',
    })
    .expect(201));
  assert.equal(transaction.ambientId, ambient.id);

  const accounts = await request(app.server)
    .get(`/api/v1/accounts?ambientId=${ambient.id}`)
    .expect(200);
  assert.deepEqual(accounts.body.data.map((item) => item.id), [account.id]);

  const transactions = await request(app.server)
    .get(`/api/v1/transactions?ambientId=${ambient.id}`)
    .expect(200);
  assert.deepEqual(transactions.body.data.map((item) => item.id), [transaction.id]);
});

test('retorna active false quando o usuário não tem ambiente associado', async () => {
  const userId = 'user-without-ambient';
  const chatId = 'chat-without-ambient';
  database.db.prepare(`
    INSERT INTO users (id, name, num_tel, chat_id)
    VALUES (?, ?, ?, ?)
  `).run(userId, 'Usuário sem ambiente', '0', chatId);

  const byId = await request(app.server)
    .get(`/api/v1/users/${userId}`)
    .expect(200);
  assert.equal(byId.body.data.active, false);

  const byChat = await request(app.server)
    .get(`/api/v1/users/chat/${chatId}`)
    .expect(200);
  assert.equal(byChat.body.data.active, false);
});

test('lista usuários por ambientId e combina com includeInactive', async () => {
  const ambientA = payload(await request(app.server)
    .post('/api/v1/ambient')
    .send({ name: 'Ambiente usuários A', type: 'standart' })
    .expect(201));
  const ambientB = payload(await request(app.server)
    .post('/api/v1/ambient')
    .send({ name: 'Ambiente usuários B', type: 'standart' })
    .expect(201));

  const userA = payload(await request(app.server)
    .post('/api/v1/users')
    .send({ name: 'Usuário ambiente A', ambientId: ambientA.id })
    .expect(201));
  await request(app.server)
    .post('/api/v1/users')
    .send({ name: 'Usuário ambiente B', ambientId: ambientB.id })
    .expect(201);

  const filtered = await request(app.server)
    .get(`/api/v1/users?ambientId=${ambientA.id}`)
    .expect(200);
  assert.deepEqual(filtered.body.data.map((user) => user.id), [userA.id]);

  await request(app.server)
    .patch(`/api/v1/ambient/${ambientA.id}`)
    .send({ active: false })
    .expect(200);

  const activeOnly = await request(app.server)
    .get(`/api/v1/users?ambientId=${ambientA.id}`)
    .expect(200);
  assert.deepEqual(activeOnly.body.data, []);

  const includingInactive = await request(app.server)
    .get(`/api/v1/users?ambientId=${ambientA.id}&includeInactive=true`)
    .expect(200);
  assert.deepEqual(includingInactive.body.data.map((user) => user.id), [userA.id]);
});

test('atualiza ambiente e dados do usuário', async () => {
  const ambient = payload(await request(app.server)
    .post('/api/v1/ambient')
    .send({ name: 'Ambiente para editar', type: 'standart' })
    .expect(201));

  const updatedAmbient = payload(await request(app.server)
    .patch(`/api/v1/ambient/${ambient.id}`)
    .send({ type: 'vip', active: false, datepayment: '2026-11-01' })
    .expect(200));
  assert.equal(updatedAmbient.type, 'vip');
  assert.equal(updatedAmbient.active, false);
  assert.equal(updatedAmbient.datepayment, '2026-11-01');

  const user = payload(await request(app.server)
    .post('/api/v1/users')
    .send({
      name: 'Usuário para editar',
      ambientId: ambient.id,
      login: 'usuario-inicial',
      senha: 'senha-inicial-123',
      chat_id: 'chat-ambiente-inativo',
    })
    .expect(201));
  assert.equal(user.num_tel, '0');
  assert.equal(user.chat_id, 'chat-ambiente-inativo');
  assert.equal(user.login, 'usuario-inicial');
  assert.equal('senha' in user, false);
  assert.equal(user.active, false);

  const initialAuthentication = payload(await request(app.server)
    .post('/api/v1/auth')
    .send({ login: 'usuario-inicial', senha: 'senha-inicial-123' })
    .expect(200));
  assert.equal(initialAuthentication.authenticated, true);

  const inactiveUserById = await request(app.server)
    .get(`/api/v1/users/${user.id}`)
    .expect(200);
  assert.equal(inactiveUserById.body.data.active, false);

  const inactiveUserByChat = await request(app.server)
    .get('/api/v1/users/chat/chat-ambiente-inativo')
    .expect(200);
  assert.equal(inactiveUserByChat.body.data.active, false);

  const updatedUser = payload(await request(app.server)
    .patch(`/api/v1/users/${user.id}`)
    .send({ num_tel: '5511888888888', chat_id: 'chat-novo', login: 'usuario-editar', senha: 'senha-forte-123' })
    .expect(200));

  assert.equal(updatedUser.num_tel, '5511888888888');
  assert.equal(updatedUser.chat_id, 'chat-novo');
  assert.equal(updatedUser.login, 'usuario-editar');
  assert.equal('senha' in updatedUser, false);
  assert.equal('password_hash' in updatedUser, false);

  const storedHash = database.db.prepare('SELECT password_hash FROM users WHERE id = ?').get(user.id).password_hash;
  assert.notEqual(storedHash, 'senha-forte-123');

  const validAuthentication = payload(await request(app.server)
    .post('/api/v1/auth')
    .send({ login: 'usuario-editar', senha: 'senha-forte-123' })
    .expect(200));
  assert.equal(validAuthentication.authenticated, true);

  const invalidAuthentication = payload(await request(app.server)
    .post('/api/v1/auth')
    .send({ login: 'usuario-editar', senha: 'senha-incorreta' })
    .expect(200));
  assert.equal(invalidAuthentication.authenticated, false);

  const missingUserAuthentication = payload(await request(app.server)
    .post('/api/v1/auth')
    .send({ login: 'login-ausente', senha: 'senha-forte-123' })
    .expect(200));
  assert.equal(missingUserAuthentication.authenticated, false);

  const fetchedUser = payload(await request(app.server)
    .get(`/api/v1/users/${user.id}`)
    .expect(200));
  assert.equal(fetchedUser.login, 'usuario-editar');
  assert.equal('senha' in fetchedUser, false);
  assert.equal('password_hash' in fetchedUser, false);

  const deletedUser = payload(await request(app.server)
    .delete(`/api/v1/users/${user.id}`)
    .expect(200));
  assert.deepEqual(deletedUser, { id: user.id, deleted: true });

  await request(app.server)
    .get(`/api/v1/users/${user.id}`)
    .expect(404);

  assert.ok(await app.repository.getAmbient(ambient.id));
});

test('cria contas, lançamento e consulta resumo', async () => {
  const accountResponse = await request(app.server)
    .post('/api/v1/accounts')
    .send({ name: 'Conta principal', type: 'checking', currency: 'BRL', openingBalanceCents: 100000 })
    .expect(201);
  const account = payload(accountResponse);
  assert.equal(account.openingBalanceCents, 100000);

  await request(app.server)
    .post('/api/v1/transactions')
    .send({
      accountId: account.id,
      type: 'income',
      amountCents: 500000,
      category: 'salário',
      occurredOn: '2026-09-01',
    })
    .expect(201);

  await request(app.server)
    .post('/api/v1/transactions')
    .send({
      accountId: account.id,
      type: 'expense',
      amountCents: 12500,
      category: 'alimentação',
      occurredOn: '2026-09-02',
    })
    .expect(201);

  const summaryResponse = await request(app.server)
    .get(`/api/v1/dashboard/summary?from=2026-09-01&to=2026-09-30&accountId=${account.id}`)
    .expect(200);
  const summary = payload(summaryResponse);
  assert.equal(summary.incomeCents, 500000);
  assert.equal(summary.expenseCents, 12500);
  assert.equal(summary.netCents, 487500);
  assert.equal(summary.balances[0].balanceCents, 587500);
});

test('filtra os dashboards por ambientId', async () => {
  const ambientA = payload(await request(app.server)
    .post('/api/v1/ambient')
    .send({ name: 'Ambiente dashboard A', type: 'standart' })
    .expect(201));
  const ambientB = payload(await request(app.server)
    .post('/api/v1/ambient')
    .send({ name: 'Ambiente dashboard B', type: 'standart' })
    .expect(201));

  const accountA = payload(await request(app.server)
    .post('/api/v1/accounts')
    .send({ name: 'Conta dashboard A', type: 'checking', ambientId: ambientA.id, openingBalanceCents: 100000 })
    .expect(201));
  const accountB = payload(await request(app.server)
    .post('/api/v1/accounts')
    .send({ name: 'Conta dashboard B', type: 'checking', ambientId: ambientB.id })
    .expect(201));

  for (const [account, income, expense, category] of [
    [accountA, 10000, 2000, 'mercado-a'],
    [accountB, 90000, 7000, 'mercado-b'],
  ]) {
    await request(app.server)
      .post('/api/v1/transactions')
      .send({ accountId: account.id, type: 'income', amountCents: income, occurredOn: '2026-10-04' })
      .expect(201);
    await request(app.server)
      .post('/api/v1/transactions')
      .send({ accountId: account.id, type: 'expense', amountCents: expense, category, occurredOn: '2026-10-04' })
      .expect(201);
  }

  const period = `from=2026-10-01&to=2026-10-31&ambientId=${ambientA.id}`;
  const summary = payload(await request(app.server)
    .get(`/api/v1/dashboard/summary?${period}`)
    .expect(200));
  assert.equal(summary.incomeCents, 10000);
  assert.equal(summary.expenseCents, 2000);
  assert.equal(summary.transactionCount, 2);
  assert.deepEqual(summary.balances.map((balance) => balance.accountId), [accountA.id]);

  const expenses = payload(await request(app.server)
    .get(`/api/v1/dashboard/expenses-by-category?${period}`)
    .expect(200));
  assert.deepEqual(expenses, [{ category: 'mercado-a', amountCents: 2000, transactionCount: 1 }]);

  const cashFlow = payload(await request(app.server)
    .get(`/api/v1/dashboard/cash-flow?${period}&groupBy=month`)
    .expect(200));
  assert.deepEqual(cashFlow, [{
    period: '2026-10',
    incomeCents: 10000,
    expenseCents: 2000,
    transferCents: 0,
    netCents: 8000,
  }]);
});

test('cria transferência atômica e retorna fluxo de caixa mensal', async () => {
  const first = payload(await request(app.server)
    .post('/api/v1/accounts')
    .send({ name: 'Origem', type: 'checking' }).expect(201));
  const second = payload(await request(app.server)
    .post('/api/v1/accounts')
    .send({ name: 'Destino', type: 'savings' }).expect(201));

  const transferResponse = await request(app.server)
    .post('/api/v1/transfers')
    .send({
      fromAccountId: first.id,
      toAccountId: second.id,
      amountCents: 30000,
      occurredOn: '2026-09-10',
    })
    .expect(201);
  assert.equal(transferResponse.body.data.amountCents, 30000);

  const transactionsResponse = await request(app.server)
    .get(`/api/v1/transactions?from=2026-09-01&to=2026-09-30&limit=10`)
    .expect(200);
  assert.equal(transactionsResponse.body.pagination.total, 4);

  const flowResponse = await request(app.server)
    .get('/api/v1/dashboard/cash-flow?from=2026-09-01&to=2026-09-30&groupBy=month')
    .expect(200);
  assert.equal(flowResponse.body.data[0].period, '2026-09');
  assert.equal(flowResponse.body.data[0].transferCents, 60000);
});

test('rejeita payload inválido e conta inexistente', async () => {
  const invalid = await request(app.server)
    .post('/api/v1/accounts')
    .send({ name: '', type: 'invalid' })
    .expect(400);
  assert.equal(invalid.body.error.code, 'VALIDATION_ERROR');

  const missing = await request(app.server)
    .post('/api/v1/transactions')
    .send({ accountId: '00000000-0000-0000-0000-000000000000', type: 'expense', amountCents: 10, occurredOn: '2026-09-01' })
    .expect(404);
  assert.equal(missing.body.error.code, 'NOT_FOUND');
});

test('atualiza conta e transação e exclui transação', async () => {
  const account = payload(await request(app.server)
    .post('/api/v1/accounts')
    .send({ name: 'Conta para editar', type: 'cash' }).expect(201));

  const updatedAccount = payload(await request(app.server)
    .patch(`/api/v1/accounts/${account.id}`)
    .send({ name: 'Caixa atualizado', openingBalanceCents: 25000 })
    .expect(200));
  assert.equal(updatedAccount.name, 'Caixa atualizado');
  assert.equal(updatedAccount.openingBalanceCents, 25000);

  const transaction = payload(await request(app.server)
    .post('/api/v1/transactions')
    .send({
      accountId: account.id,
      type: 'expense',
      amountCents: 1000,
      category: 'antiga',
      description: 'Descrição antiga',
      occurredOn: '2026-09-12',
    }).expect(201));

  const updatedTransaction = payload(await request(app.server)
    .patch(`/api/v1/transactions/${transaction.id}`)
    .send({ amountCents: 2500, category: 'nova', description: 'Descrição atualizada' })
    .expect(200));
  assert.equal(updatedTransaction.amountCents, 2500);
  assert.equal(updatedTransaction.category, 'nova');

  const deleted = payload(await request(app.server)
    .delete(`/api/v1/transactions/${transaction.id}`)
    .expect(200));
  assert.equal(deleted.deleted, true);

  const remaining = await request(app.server)
    .get(`/api/v1/transactions?accountId=${account.id}`)
    .expect(200);
  assert.equal(remaining.body.pagination.total, 0);
});

function agentMcp(ambientId, method, params, id = 900) {
  return request(app.server)
    .post(`/mcp/agent?ambientId=${ambientId}`)
    .set('accept', 'application/json, text/event-stream')
    .send({ jsonrpc: '2.0', id, method, params });
}

test('MCP do agente: ambiente na URL, IDs curtos e respostas em texto compacto', async () => {
  const ambient = payload(await request(app.server).post('/api/v1/ambient').send({ name: 'Ambiente agente', type: 'vip' }).expect(201));
  const account = payload(await request(app.server).post('/api/v1/accounts').send({
    name: 'Nubank', type: 'checking', ambientId: ambient.id, openingBalanceCents: 10000,
  }).expect(201));

  await request(app.server).post('/mcp/agent').send({}).expect(400);

  const tools = mcpResult(await agentMcp(ambient.id, 'tools/list', undefined, 901).expect(200)).tools;
  assert.deepEqual(tools.map((tool) => tool.name), [
    'list_accounts', 'create_account', 'create_transaction', 'list_transactions', 'update_transaction',
    'delete_transaction', 'create_transfer', 'get_summary', 'get_expenses_by_category',
  ]);
  assert.equal('ambientId' in tools.find((tool) => tool.name === 'create_transaction').inputSchema.properties, false);

  const call = async (name, args, id) => {
    const result = mcpResult(await agentMcp(ambient.id, 'tools/call', { name, arguments: args }, id).expect(200));
    assert.equal(result.isError, undefined, result.content?.[0]?.text);
    assert.equal(result.structuredContent, undefined);
    return result.content[0].text;
  };

  const created = await call('create_transaction', {
    accountId: account.id.slice(0, 8), type: 'expense', amountCents: 4590,
    category: 'Pets', description: 'Ração', occurredOn: '2026-10-05',
  }, 902);
  assert.match(created, /Registrado: [0-9a-f]{8} \| 2026-10-05 \| Saída \| R\$ 45,90 \| Nubank \| pets \| Ração/);
  const shortTx = created.split(' ')[1];

  const listed = await call('list_transactions', { from: '2026-10-01', to: '2026-10-31', search: 'raç' }, 903);
  assert.match(listed, /^1 de 1\n/);
  assert.match(await call('update_transaction', { id: shortTx, amountCents: 5000 }, 904), /R\$ 50,00/);

  const context = payload(await request(app.server).get(`/api/v1/agent/context?ambientId=${ambient.id}`).expect(200));
  assert.equal(context.accounts[0].shortId, account.id.slice(0, 8));
  assert.equal(context.categories[0], 'pets');
  assert.ok(context.categories.includes('alimentação'));

  assert.match(await call('delete_transaction', { id: shortTx }, 905), /^Excluído:/);
});
