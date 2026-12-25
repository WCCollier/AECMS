import { computeStats, diffDatasets, parseDataset } from './dataset.schema';
import { validDataset } from './fixtures';

const errorsFor = (mut: (d: any) => void) => {
  const d = validDataset();
  mut(d);
  const r = parseDataset(d);
  return r.ok ? [] : r.errors.join('\n');
};

describe('dataset schema', () => {
  it('accepts a valid dataset and normalises empty URLs', () => {
    const r = parseDataset(validDataset());
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.data.nodes[0].url).toBeUndefined();
      expect(r.data.edges[0].archive_url).toBeUndefined();
    }
  });

  it('accepts a JSON string', () => {
    expect(parseDataset(JSON.stringify(validDataset())).ok).toBe(true);
    expect(parseDataset('{nope').ok).toBe(false);
  });

  it('allows re-uploading the same wave number', () => {
    expect(parseDataset({ ...validDataset(), wave: 1 }).ok).toBe(true);
  });

  it('rejects bad version, wave and date', () => {
    expect(errorsFor((d) => (d.schema_version = 2))).toContain('schema_version');
    expect(errorsFor((d) => (d.wave = 0))).toContain('wave');
    expect(errorsFor((d) => (d.generated_at = 'yesterday'))).toContain('generated_at');
  });

  it('rejects unknown references and duplicates', () => {
    expect(errorsFor((d) => d.seeds.push('ghost'))).toContain('Seed "ghost"');
    expect(errorsFor((d) => (d.edges[0].to = 'ghost'))).toContain('Unknown node "ghost"');
    expect(errorsFor((d) => d.nodes.push({ ...d.nodes[0] }))).toContain('Duplicate node id');
    expect(errorsFor((d) => d.edges.push({ ...d.edges[0] }))).toContain('Duplicate edge id');
    expect(errorsFor((d) => (d.shortlist[0].items[0].node_id = 'ghost'))).toContain('shortlist');
  });

  it('rejects bad node ids and trad-excluded', () => {
    expect(errorsFor((d) => (d.nodes[0].id = 'Bad_ID'))).toContain('nodes.0.id');
    expect(errorsFor((d) => (d.nodes[0].indie_status = 'trad-excluded'))).toContain('indie_status');
  });

  it('requires co-publishes edges to be authorship', () => {
    expect(errorsFor((d) => (d.edges[1].edge_type = 'blurb'))).toContain("'co-publishes'");
  });

  it('allows only https URLs', () => {
    expect(errorsFor((d) => (d.edges[0].source_url = 'http://x.example'))).toContain('https');
    expect(errorsFor((d) => (d.edges[0].source_url = 'javascript:alert(1)'))).toContain('https');
    expect(errorsFor((d) => (d.nodes[1].url = 'http://x.example'))).toContain('https');
    expect(errorsFor((d) => delete d.edges[0].source_url)).toContain('source_url');
  });

  it('rejects HTML and over-long notes', () => {
    expect(errorsFor((d) => (d.nodes[0].public_note = '<script>x</script>'))).toContain('HTML');
    expect(errorsFor((d) => (d.edges[0].public_note = 'x'.repeat(301)))).toContain('public_note');
    expect(errorsFor((d) => (d.nodes[0].name = ''))).toContain('name');
  });

  it('caps node count and payload size', () => {
    const many = validDataset();
    many.nodes = Array.from({ length: 2001 }, (_, i) => ({ id: `n${i}`, type: 'book', name: 'x', indie_status: 'indie', hop: 1 }));
    many.seeds = [];
    many.edges = [];
    many.shortlist = [];
    expect(parseDataset(many).ok).toBe(false);
    const big = validDataset();
    big.nodes[0].tone = 'x'.repeat(1000);
    big.padding = 'y'.repeat(2 * 1024 * 1024);
    const r = parseDataset(big);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors[0]).toContain('2 MB');
  });

  it('computes stats and diffs', () => {
    const d: any = parseDataset(validDataset());
    const stats = computeStats(d.data);
    expect(stats).toEqual({ nodes: 3, edges: 2, authors: 1, reviewers: 1, books: 1 });
    const next = { ...d.data, nodes: [...d.data.nodes.slice(1), { ...d.data.nodes[0], id: 'new-1' }, { ...d.data.nodes[0], id: 'new-2' }] };
    expect(diffDatasets(next, d.data)).toEqual({ node_delta: 1, edge_delta: 0, nodes_added: 2, nodes_removed: 1 });
    expect(diffDatasets(d.data, null).nodes_added).toBe(3);
  });
});
