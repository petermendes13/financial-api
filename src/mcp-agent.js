/**
 * MCP enxuto para o agente do WhatsApp (n8n).
 *
 * Diferenças em relação a /mcp (que continua igual):
 * - O ambiente vem na URL (/mcp/agent?ambientId=<uuid>), então o modelo não precisa
 *   repetir o ambientId em toda chamada.
 * - Só as 9 ferramentas que o agente usa, com descrições curtas.
 * - Respostas em texto compacto (uma linha por item, valores já em R$) e IDs curtos
 *   de 8 caracteres. As ferramentas aceitam o ID curto ou o completo.
 * - Sem structuredContent duplicado: o modelo recebe só o texto.
 */
const { z } = require('zod');
const { firstDayOfCurrentMonth, today } = require('./validation');

const SHORT_ID = 8;
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD.');
const idRef = z.string().trim().min(4).max(36);
const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const TYPE_LABEL = {
  income: 'Entrada',
  expense: 'Saída',
  transfer_in: 'Transf. entrada',
  transfer_out: 'Transf. saída',
};

const brlFormat = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const brl = (cents) => brlFormat.format((cents || 0) / 100).replace(/ /g, ' ');
const shortId = (id) => (id ? String(id).slice(0, SHORT_ID) : '');
const daysAgo = (n) => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
};

function txLine(t) {
  return [
    shortId(t.id),
    t.occurredOn,
    TYPE_LABEL[t.type] || t.type,
    brl(t.amountCents),
    t.accountName || '',
    t.category || '-',
    t.description || '-',
  ].join(' | ');
}

function requireUpdateFields(input) {
  if (Object.values(input).every((value) => value === undefined)) {
    throw new Error('Informe pelo menos um campo para atualizar.');
  }
}

/**
 * Monta as ferramentas do agente para um ambiente. Cada handler devolve uma string.
 * Separado do servidor MCP para poder ser testado sem o SDK.
 */
function buildAgentTools(repository, ambientId) {
  const accountId = (ref) => repository.resolveIdInAmbient('accounts', ref, ambientId, 'Conta');
  const transactionId = (ref) => repository.resolveIdInAmbient('transactions', ref, ambientId, 'Lançamento');
  const range = ({ from, to }) => {
    const r = { from: from || firstDayOfCurrentMonth(), to: to || today() };
    if (r.from > r.to) throw new Error('A data inicial deve ser menor ou igual à data final.');
    return r;
  };

  return [
    {
      name: 'list_accounts',
      description: 'Lista contas com saldo atual. Saída: id | nome | tipo | saldo.',
      inputSchema: {},
      readOnly: true,
      handler: () => {
        const accounts = repository.listAccounts({ ambientId });
        if (!accounts.length) return 'Nenhuma conta cadastrada.';
        const { balances } = repository.getDashboardSummary({ from: today(), to: today(), ambientId });
        const byId = new Map(balances.map((b) => [b.accountId, b.balanceCents]));
        return accounts
          .map((a) => [shortId(a.id), a.name, a.type, brl(byId.get(a.id) ?? a.openingBalanceCents)].join(' | '))
          .join('\n');
      },
    },
    {
      name: 'create_account',
      description: 'Cria conta. type: cash|checking|savings|credit_card|investment|other.',
      inputSchema: {
        name: z.string().trim().min(1).max(120),
        type: z.enum(['cash', 'checking', 'savings', 'credit_card', 'investment', 'other']),
        openingBalanceCents: z.number().int().default(0),
      },
      handler: (input) => {
        const a = repository.createAccount({ ...input, currency: 'BRL', active: true, ambientId });
        return `Conta criada: ${shortId(a.id)} | ${a.name} | ${a.type} | ${brl(a.openingBalanceCents)}`;
      },
    },
    {
      name: 'create_transaction',
      description: 'Registra receita/despesa. Valor em centavos. reversesId: id do lançamento estornado (opcional).',
      inputSchema: {
        accountId: idRef,
        type: z.enum(['income', 'expense']),
        amountCents: z.number().int().min(1),
        category: z.string().trim().min(1).max(80),
        description: z.string().trim().max(500).optional(),
        occurredOn: isoDate,
        reversesId: idRef.optional(),
      },
      handler: ({ accountId: accountRef, reversesId, category, ...input }) => {
        const metadata = reversesId ? { reversesTransactionId: transactionId(reversesId) } : undefined;
        const t = repository.createTransaction({
          ...input,
          category: category.toLowerCase(),
          accountId: accountId(accountRef),
          ambientId,
          metadata,
        });
        return `Registrado: ${txLine(t)}`;
      },
    },
    {
      name: 'list_transactions',
      description: 'Lista lançamentos (mais recentes primeiro). Padrão: últimos 30 dias, 20 itens. search busca em descrição/categoria/conta. Saída: id | data | tipo | valor | conta | categoria | descrição.',
      inputSchema: {
        from: isoDate.optional(),
        to: isoDate.optional(),
        type: z.enum(['income', 'expense', 'transfer_in', 'transfer_out']).optional(),
        category: z.string().trim().max(80).optional(),
        accountId: idRef.optional(),
        search: z.string().trim().max(80).optional(),
        limit: z.number().int().min(1).max(50).default(20),
      },
      readOnly: true,
      handler: ({ accountId: accountRef, limit, from, to, ...filters }) => {
        const result = repository.listTransactions({
          ...filters,
          ambientId,
          accountId: accountRef ? accountId(accountRef) : undefined,
          from: from || daysAgo(30),
          to: to || today(),
          limit: limit ?? 20,
          offset: 0,
        });
        if (!result.items.length) return 'Nenhum lançamento encontrado.';
        const head = `${result.items.length} de ${result.total}`;
        return [head, ...result.items.map(txLine)].join('\n');
      },
    },
    {
      name: 'update_transaction',
      description: 'Altera receita/despesa (envie só os campos que mudam).',
      inputSchema: {
        id: idRef,
        amountCents: z.number().int().min(1).optional(),
        category: z.string().trim().min(1).max(80).optional(),
        description: z.string().trim().max(500).optional(),
        occurredOn: isoDate.optional(),
        accountId: idRef.optional(),
      },
      handler: ({ id, accountId: accountRef, ...input }) => {
        const fullId = transactionId(id);
        const changes = { ...input };
        if (accountRef) changes.accountId = accountId(accountRef);
        if (changes.category) changes.category = changes.category.toLowerCase();
        requireUpdateFields(changes);
        Object.keys(changes).forEach((k) => changes[k] === undefined && delete changes[k]);
        return `Alterado: ${txLine(repository.updateTransaction(fullId, changes))}`;
      },
    },
    {
      name: 'delete_transaction',
      description: 'Exclui receita/despesa permanentemente.',
      inputSchema: { id: idRef },
      destructive: true,
      handler: ({ id }) => {
        const fullId = transactionId(id);
        const t = repository.getTransaction(fullId);
        repository.deleteTransaction(fullId);
        return `Excluído: ${txLine(t)}`;
      },
    },
    {
      name: 'create_transfer',
      description: 'Transfere entre duas contas do usuário. Valor em centavos.',
      inputSchema: {
        fromAccountId: idRef,
        toAccountId: idRef,
        amountCents: z.number().int().min(1),
        occurredOn: isoDate,
        description: z.string().trim().max(500).optional(),
      },
      handler: ({ fromAccountId, toAccountId, ...input }) => {
        const tr = repository.createTransfer({
          ...input,
          fromAccountId: accountId(fromAccountId),
          toAccountId: accountId(toAccountId),
        });
        const name = (id) => repository.getAccount(id)?.name || shortId(id);
        return `Transferido: ${brl(tr.amountCents)} | ${name(tr.fromAccountId)} → ${name(tr.toAccountId)} | ${tr.occurredOn}`;
      },
    },
    {
      name: 'get_summary',
      description: 'Resumo do período (padrão: mês atual): entradas, saídas, resultado e saldos das contas.',
      inputSchema: { from: isoDate.optional(), to: isoDate.optional() },
      readOnly: true,
      handler: (input) => {
        const r = range(input);
        const s = repository.getDashboardSummary({ ...r, ambientId });
        return [
          `Período ${r.from} a ${r.to} (${s.transactionCount} lançamentos)`,
          `Entradas: ${brl(s.incomeCents)} | Saídas: ${brl(s.expenseCents)} | Resultado: ${brl(s.netCents)}`,
          'Saldos em ' + r.to + ':',
          ...s.balances.map((b) => `${b.name}: ${brl(b.balanceCents)}`),
        ].join('\n');
      },
    },
    {
      name: 'get_expenses_by_category',
      description: 'Despesas do período por categoria (padrão: mês atual).',
      inputSchema: { from: isoDate.optional(), to: isoDate.optional() },
      readOnly: true,
      handler: (input) => {
        const r = range(input);
        const rows = repository.getExpensesByCategory({ ...r, ambientId });
        if (!rows.length) return `Sem despesas de ${r.from} a ${r.to}.`;
        return [`${r.from} a ${r.to}:`, ...rows.map((c) => `${c.category}: ${brl(c.amountCents)} (${c.transactionCount})`)].join('\n');
      },
    },
  ];
}

function createAgentMcpServer(repository, ambientId) {
  const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
  const server = new McpServer(
    { name: 'financial-api-agent', version: '1.0.0' },
    { instructions: 'Valores em centavos; datas YYYY-MM-DD; IDs curtos aceitos.' },
  );
  for (const tool of buildAgentTools(repository, ambientId)) {
    server.registerTool(tool.name, {
      description: tool.description,
      inputSchema: tool.inputSchema,
      annotations: {
        readOnlyHint: Boolean(tool.readOnly),
        destructiveHint: Boolean(tool.destructive),
        openWorldHint: false,
      },
    }, async (input) => ({ content: [{ type: 'text', text: tool.handler(input) }] }));
  }
  return server;
}

async function agentMcpRoutes(app) {
  app.route({
    method: ['GET', 'POST', 'DELETE'],
    url: '/mcp/agent',
    handler: async (request, reply) => {
      const ambientId = String(request.query?.ambientId || '');
      if (!uuidRe.test(ambientId) || !app.repository.getAmbient(ambientId)) {
        return reply.code(400).send({ error: { code: 'INVALID_AMBIENT', message: 'Informe ?ambientId= com um ambiente válido.' } });
      }

      const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
      const server = createAgentMcpServer(app.repository, ambientId);
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      await server.connect(transport);
      reply.hijack();

      try {
        await transport.handleRequest(request.raw, reply.raw, request.body);
      } catch (error) {
        request.log.error({ err: error }, 'Falha ao processar requisição MCP do agente.');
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

module.exports = { buildAgentTools, createAgentMcpServer, agentMcpRoutes, SHORT_ID };
