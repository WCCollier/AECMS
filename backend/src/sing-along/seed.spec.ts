// eslint-disable-next-line @typescript-eslint/no-require-imports
const { seedSingAlong, loadSeedSongs } = require('../../prisma/seeds/sing-along');

function make(over: any = {}) {
  const prisma: any = {
    page: { findFirst: jest.fn().mockResolvedValue(null), create: jest.fn().mockResolvedValue({}) },
    tag: { upsert: jest.fn().mockResolvedValue({ id: 'christmas-id' }) },
    singAlongSong: { findUnique: jest.fn().mockResolvedValue(null), create: jest.fn().mockResolvedValue({}) },
    ...over,
  };
  return prisma;
}
const quiet = () => undefined;

describe('sing-along seed', () => {
  it('seeds six published Christmas carols in catalog order and mounts the page', async () => {
    const prisma = make();
    await seedSingAlong(prisma, quiet, quiet);
    expect(prisma.tag.upsert).toHaveBeenCalledWith(expect.objectContaining({ where: { slug: 'christmas' }, update: {} }));
    const rows = prisma.singAlongSong.create.mock.calls.map((c: any) => c[0].data);
    expect(rows.map((r: any) => r.display_order)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(rows.every((r: any) => r.status === 'published' && r.tags.create[0].tag_id === 'christmas-id')).toBe(true);
    expect(prisma.page.create.mock.calls[0][0].data).toMatchObject({ slug: 'sing-along', module_key: 'sing-along', status: 'published', visibility: 'public', show_in_nav: false });
  });

  it('never touches songs that already exist (even soft-deleted ones)', async () => {
    const prisma = make({ singAlongSong: { findUnique: jest.fn().mockResolvedValue({ id: 'x' }), create: jest.fn() } });
    await seedSingAlong(prisma, quiet, quiet);
    expect(prisma.singAlongSong.create).not.toHaveBeenCalled();
  });

  it('does not clobber an existing module page or a root page at /sing-along', async () => {
    const mounted = make({ page: { findFirst: jest.fn().mockResolvedValueOnce({ id: 'p' }), create: jest.fn() } });
    await seedSingAlong(mounted, quiet, quiet);
    expect(mounted.page.create).not.toHaveBeenCalled();
    const warn = jest.fn();
    const taken = make({ page: { findFirst: jest.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({ id: 'q' }), create: jest.fn() } });
    await seedSingAlong(taken, quiet, warn);
    expect(taken.page.create).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
  });

  it('loads all six', () => {
    expect(loadSeedSongs()).toHaveLength(6);
  });
});
