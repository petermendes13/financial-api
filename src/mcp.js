const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const { z } = require('zod');
const {
  accountSchema,
  userSchema,
  ambientSchema,
  transactionSchema,
  transferSchema,
  parseDateRange,
} = require('./validation');

const uuid = z.string().uuid();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use o formato YYYY-MM-DD.');
const rangeSchema = z.object({
  from: isoDate.optional(),
  to: isoDate.optional(),
  accountId: uuid.optional(),
  ambientId: uuid,
}).strict();
const { ambientId: accountAmbientField, ...accountUpdateFields } = accountSchema.partial().strict().shape;
const { ambientId: userAmbientField, ...userUpdateFields } = userSchema.partial().strict().shape;
const transactionUpdateFields = Object.fromEntries(
  Object.entries(transactionSchema.partial().strict().shape).filter(([field]) => field !== 'ambientId'),
);
const writeAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
};
const updateAnnotations = { ...writeAnnotations, destructiveHint: true, idempotentHint: true };
const deleteAnnotations = { ...updateAnnotations, idempotentHint: true };

function toolResult(data) {
  return {
    content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
    structuredContent: Array.isArray(data) ? { data } : data,
  };
}

function requireScope(entity, ambientId, name, scopeField = 'ambientId') {
  if (!entity) throw new Error(`${name} não encontrado.`);
  if (entity[scopeField] !== ambientId) {
    throw new Error(`${name} não pertence ao ambiente informado.`);
  }
  return entity;
}

function requireUpdateFields(input) {
  if (Object.keys(input).length === 0) {
    throw new Error('Informe pelo menos um campo para atualizar.');
  }
}

function getDateRange(input) {
  const result = parseDateRange(input);
  if (!result.success) {
    throw new Error(result.error.issues.map((issue) => issue.message).join(' '));
  }
  return result.data;
}

function createMcpServer(repository) {
  const server = new McpServer(
    { name: 'financial-api', version: '1.0.0' },
    {
      instructions: 'Ferramentas MCP para as operações da API financeira, exceto autenticação. Informe ambientId nas consultas e operações de dados vinculados a um ambiente. A criação de um ambiente é a exceção, pois gera um novo ambientId.',
    },
  );
  const register = (name, description, inputSchema, handler, annotations = updateAnnotations) => {
    server.registerTool(name, { description, inputSchema, annotations }, async (input) => toolResult(handler(input)));
  };

  register('get_api_health', 'Verifica se a API financeira está disponível.', {}, () => ({
    status: 'ok',
    service: 'financial-api',
    timestamp: new Date().toISOString(),
  }), { ...writeAnnotations, readOnlyHint: true, idempotentHint: true });

  register('create_account', 'Cria uma conta financeira no ambiente informado.', {
    ...accountSchema.shape,
    ambientId: uuid,
  }, (input) => repository.createAccount(input), writeAnnotations);
  register('list_accounts', 'Lista as contas do ambiente informado.', {
    ambientId: uuid,
    includeInactive: z.boolean().default(false),
  }, ({ ambientId, includeInactive }) => repository.listAccounts({ ambientId, includeInactive }), { ...writeAnnotations, readOnlyHint: true, idempotentHint: true });
  register('get_account', 'Consulta uma conta pertencente ao ambiente informado.', {
    id: uuid,
    ambientId: uuid,
  }, ({ id, ambientId }) => requireScope(repository.getAccount(id), ambientId, 'Conta'), { ...writeAnnotations, readOnlyHint: true, idempotentHint: true });
  register('update_account', 'Atualiza uma conta do ambiente informado.', {
    id: uuid,
    ambientId: uuid,
    ...accountUpdateFields,
    newAmbientId: accountAmbientField,
  }, ({ id, ambientId, newAmbientId, ...input }) => {
    requireScope(repository.getAccount(id), ambientId, 'Conta');
    requireUpdateFields(input);
    if (newAmbientId !== undefined) input.ambientId = newAmbientId;
    return repository.updateAccount(id, input);
  });

  register('create_user', 'Cria um usuário no ambiente informado.', userSchema.shape, (input) => repository.createUser(input), writeAnnotations);
  register('list_users', 'Lista os usuários do ambiente informado.', {
    ambientId: uuid,
    includeInactive: z.boolean().default(false),
  }, ({ ambientId, includeInactive }) => repository.listUsers({ ambientId, includeInactive }), { ...writeAnnotations, readOnlyHint: true, idempotentHint: true });
  register('get_user', 'Consulta um usuário pertencente ao ambiente informado.', {
    id: uuid,
    ambientId: uuid,
  }, ({ id, ambientId }) => requireScope(repository.getUser(id), ambientId, 'Usuário'), { ...writeAnnotations, readOnlyHint: true, idempotentHint: true });
  register('get_user_by_chat_id', 'Consulta um usuário pelo chat_id dentro do ambiente informado.', {
    chat_id: z.string().min(1).max(100),
    ambientId: uuid,
  }, ({ chat_id, ambientId }) => requireScope(repository.getUserByChatId(chat_id), ambientId, 'Usuário'), { ...writeAnnotations, readOnlyHint: true, idempotentHint: true });
  register('update_user', 'Atualiza um usuário pertencente ao ambiente informado.', {
    id: uuid,
    ambientId: uuid,
    ...userUpdateFields,
    newAmbientId: userAmbientField,
  }, ({ id, ambientId, newAmbientId, ...input }) => {
    requireScope(repository.getUser(id), ambientId, 'Usuário');
    requireUpdateFields(input);
    if (newAmbientId !== undefined) input.ambientId = newAmbientId;
    return repository.updateUser(id, input);
  });
  register('delete_user', 'Exclui um usuário pertencente ao ambiente informado.', {
    id: uuid,
    ambientId: uuid,
  }, ({ id, ambientId }) => {
    requireScope(repository.getUser(id), ambientId, 'Usuário');
    return repository.deleteUser(id);
  }, deleteAnnotations);

  register('create_ambient', 'Cria um novo ambiente. O novo ambientId é retornado no resultado.', ambientSchema.shape, (input) => repository.createAmbient(input), writeAnnotations);
  register('list_ambients', 'Consulta o ambiente informado e seus usuários.', {
    ambientId: uuid,
    includeInactive: z.boolean().default(false),
  }, ({ ambientId, includeInactive }) => {
    const ambient = requireScope(repository.getAmbient(ambientId), ambientId, 'Ambiente', 'id');
    const listed = repository.listAmbients({ includeInactive }).find((item) => item.id === ambientId);
    return [listed || { ...ambient, users: [] }];
  }, { ...writeAnnotations, readOnlyHint: true, idempotentHint: true });
  register('get_ambient', 'Consulta um ambiente pelo ambientId.', {
    ambientId: uuid,
  }, ({ ambientId }) => requireScope(repository.getAmbient(ambientId), ambientId, 'Ambiente', 'id'), { ...writeAnnotations, readOnlyHint: true, idempotentHint: true });
  register('update_ambient', 'Atualiza o ambiente identificado por ambientId.', {
    ambientId: uuid,
    ...ambientSchema.partial().strict().shape,
  }, ({ ambientId, ...input }) => {
    requireUpdateFields(input);
    return repository.updateAmbient(ambientId, input);
  });

  register('create_transaction', 'Cria um lançamento financeiro na conta e no ambiente informados.', {
    ...transactionSchema.shape,
    ambientId: uuid,
  }, ({ accountId, ambientId, ...input }) => {
    requireScope(repository.getAccount(accountId), ambientId, 'Conta');
    return repository.createTransaction({ ...input, accountId, ambientId });
  }, writeAnnotations);
  register('list_transactions', 'Lista lançamentos do ambiente informado com filtros e paginação.', {
    accountId: uuid.optional(),
    ambientId: uuid,
    type: z.enum(['income', 'expense', 'transfer_in', 'transfer_out']).optional(),
    category: z.string().trim().max(80).optional(),
    from: isoDate.optional(),
    to: isoDate.optional(),
    limit: z.number().int().min(1).max(200).default(50),
    offset: z.number().int().min(0).default(0),
  }, (filters) => {
    if (filters.from && filters.to && filters.from > filters.to) {
      throw new Error('A data inicial deve ser menor ou igual à data final.');
    }
    return repository.listTransactions(filters);
  }, { ...writeAnnotations, readOnlyHint: true, idempotentHint: true });
  register('get_transaction', 'Consulta um lançamento pertencente ao ambiente informado.', {
    id: uuid,
    ambientId: uuid,
  }, ({ id, ambientId }) => requireScope(repository.getTransaction(id), ambientId, 'Lançamento'), { ...writeAnnotations, readOnlyHint: true, idempotentHint: true });
  register('update_transaction', 'Atualiza um lançamento pertencente ao ambiente informado.', {
    id: uuid,
    ambientId: uuid,
    ...transactionUpdateFields,
  }, ({ id, ambientId, ...input }) => {
    requireScope(repository.getTransaction(id), ambientId, 'Lançamento');
    requireUpdateFields(input);
    if (input.accountId) requireScope(repository.getAccount(input.accountId), ambientId, 'Conta');
    return repository.updateTransaction(id, { ...input, ambientId });
  });
  register('delete_transaction', 'Exclui um lançamento pertencente ao ambiente informado.', {
    id: uuid,
    ambientId: uuid,
  }, ({ id, ambientId }) => {
    requireScope(repository.getTransaction(id), ambientId, 'Lançamento');
    return repository.deleteTransaction(id);
  }, deleteAnnotations);

  register('create_transfer', 'Cria uma transferência entre contas do ambiente informado.', {
    ...transferSchema.shape,
    ambientId: uuid,
  }, ({ ambientId, ...input }) => {
    requireScope(repository.getAccount(input.fromAccountId), ambientId, 'Conta de origem');
    requireScope(repository.getAccount(input.toAccountId), ambientId, 'Conta de destino');
    return repository.createTransfer(input);
  }, writeAnnotations);
  register('get_transfer', 'Consulta uma transferência entre contas do ambiente informado.', {
    transferId: uuid,
    ambientId: uuid,
  }, ({ transferId, ambientId }) => {
    const transfer = repository.getTransfer(transferId);
    requireScope(repository.getAccount(transfer.fromAccountId), ambientId, 'Conta de origem');
    requireScope(repository.getAccount(transfer.toAccountId), ambientId, 'Conta de destino');
    return transfer;
  }, { ...writeAnnotations, readOnlyHint: true, idempotentHint: true });
  register('update_transfer', 'Atualiza uma transferência pertencente ao ambiente informado.', {
    transferId: uuid,
    ambientId: uuid,
    ...transferSchema.partial().strict().shape,
  }, ({ transferId, ambientId, ...input }) => {
    const transfer = repository.getTransfer(transferId);
    requireScope(repository.getAccount(transfer.fromAccountId), ambientId, 'Conta de origem');
    requireScope(repository.getAccount(transfer.toAccountId), ambientId, 'Conta de destino');
    requireUpdateFields(input);
    if (input.fromAccountId) requireScope(repository.getAccount(input.fromAccountId), ambientId, 'Conta de origem');
    if (input.toAccountId) requireScope(repository.getAccount(input.toAccountId), ambientId, 'Conta de destino');
    return repository.updateTransfer(transferId, input);
  });
  register('delete_transfer', 'Exclui uma transferência pertencente ao ambiente informado.', {
    transferId: uuid,
    ambientId: uuid,
  }, ({ transferId, ambientId }) => {
    const transfer = repository.getTransfer(transferId);
    requireScope(repository.getAccount(transfer.fromAccountId), ambientId, 'Conta de origem');
    requireScope(repository.getAccount(transfer.toAccountId), ambientId, 'Conta de destino');
    return repository.deleteTransfer(transferId);
  }, deleteAnnotations);

  register('get_financial_summary', 'Retorna receitas, despesas, resultado líquido, transferências e saldos do ambiente informado.', rangeSchema.shape, (input) => repository.getDashboardSummary(getDateRange(input)), { ...writeAnnotations, readOnlyHint: true, idempotentHint: true });
  register('get_expenses_by_category', 'Agrupa as despesas por categoria no período e ambiente informados.', rangeSchema.shape, (input) => repository.getExpensesByCategory(getDateRange(input)), { ...writeAnnotations, readOnlyHint: true, idempotentHint: true });
  register('get_cash_flow', 'Retorna o fluxo de caixa diário ou mensal no período e ambiente informados.', {
    ...rangeSchema.shape,
    groupBy: z.enum(['day', 'month']).default('day'),
  }, ({ groupBy, ...input }) => repository.getCashFlow({ ...getDateRange(input), groupBy }), { ...writeAnnotations, readOnlyHint: true, idempotentHint: true });

  return server;
}

async function mcpRoutes(app) {
  app.route({
    method: ['GET', 'POST', 'DELETE'],
    url: '/mcp',
    handler: async (request, reply) => {
      const server = createMcpServer(app.repository);
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      await server.connect(transport);
      reply.hijack();

      try {
        await transport.handleRequest(request.raw, reply.raw, request.body);
      } catch (error) {
        request.log.error({ err: error }, 'Falha ao processar requisição MCP.');
        if (!reply.raw.headersSent) {
          reply.raw.writeHead(500, { 'content-type': 'application/json' });
          reply.raw.end(JSON.stringify({ error: 'Erro interno do servidor MCP.' }));
        } else if (!reply.raw.writableEnded) {
          reply.raw.destroy(error);
        }
      } finally {
        await server.close();
      }
    },
  });
}

module.exports = { createMcpServer, mcpRoutes };
