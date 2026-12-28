import { buildBackstageServer } from './backstage-tools';

/** MCP compatibility with the relational graph (Phase 32 PR 0): drafts only, additive apply_plan, nothing new to publish. */
describe('submit_recommendation_dataset with the relational graph', () => {
  const build = (recommendations: any) => {
    const audit = { log: jest.fn() };
    const server: any = buildBackstageServer(
      { id: 'u', session_type: 'backstage', agent_token_id: 't', agent_caps: ['recommendations.submit'] },
      { config: { get: () => 'http://x' }, audit, caps: { can: jest.fn().mockResolvedValue(true) }, recommendations } as any,
    );
    return server;
  };
  const call = (server: any, name: string, args: any) => server._registeredTools[name].handler(args, {});
  const body = (res: any) => JSON.parse(res.content[0].text);

  it('returns apply_plan with only the summary and the blocking flag (no blocking item details)', async () => {
    const createDraft = jest.fn().mockResolvedValue({
      id: 'd1', wave: 2, status: 'draft', stats: {}, diff_vs_published: {},
      apply_plan: { blocking: true, summary: { created: 1 }, blocking_items: [{ code: 'uid_mismatch', slug: 'x', uid: 'secret-uid' }], warnings: [{ code: 'w' }] },
    });
    const res = await call(build({ createDraft }), 'submit_recommendation_dataset', { dataset: { a: 1 } });
    expect(res.isError).toBeFalsy();
    const out = body(res);
    expect(out.apply_plan).toEqual({ summary: { created: 1 }, blocking: true });
    expect(JSON.stringify(out)).not.toContain('secret-uid');
    expect(out.status).toBe('draft');
  });

  it('still works when the plan is unavailable', async () => {
    const createDraft = jest.fn().mockResolvedValue({ id: 'd1', wave: 2, status: 'draft', stats: {}, diff_vs_published: {}, apply_plan: null });
    const out = body(await call(build({ createDraft }), 'submit_recommendation_dataset', { dataset: {} }));
    expect(out.id).toBe('d1');
    expect(out.apply_plan).toBeUndefined();
  });

  it('offers no rehearse, resolve, publish, merge or flag tool', () => {
    const names = Object.keys(build({})._registeredTools);
    expect(names.join()).not.toMatch(/rehears|resolve|publish|merge|flag|backfill|reapply/);
  });
});
