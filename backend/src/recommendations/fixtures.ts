export const validDataset = (): any => ({
  schema_version: 1,
  generated_at: '2026-12-01T00:00:00Z',
  wave: 2,
  seeds: ['rev-a'],
  nodes: [
    { id: 'rev-a', type: 'reviewer', name: 'Reviewer A', indie_status: 'indie', hop: 0, url: '' },
    { id: 'auth-b', type: 'author', name: 'Author B', indie_status: 'small-press', hop: 1, url: 'https://b.example/' },
    { id: 'book-c', type: 'book', name: 'Book C', author: 'Author B', indie_status: 'indie', hop: 2 },
  ],
  edges: [
    { id: 'e1', from: 'rev-a', to: 'book-c', relation: 'reviewed-positively', edge_type: 'full-review', source_url: 'https://rev.example/c', archive_url: '', date_found: '2026-11-01' },
    { id: 'e2', from: 'auth-b', to: 'book-c', relation: 'co-publishes', edge_type: 'authorship', source_url: 'https://b.example/c', date_found: '2026-11-01' },
  ],
  shortlist: [{ reader_type: 'Grimdark fans', items: [{ node_id: 'book-c', why: 'Great' }] }],
});
