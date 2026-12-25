import { render, screen, fireEvent } from '@testing-library/react';
import { SourceLinks } from '@/components/recommendations/SourceLinks';
import { SupportCallouts } from '@/components/recommendations/SupportCallouts';
import { SuggestionForm } from '@/components/recommendations/SuggestionForm';
import { Catalogue } from '@/components/recommendations/Catalogue';
import { CALLOUT_DEFAULTS, sourceLinkModel, type RecEdge, type RecNode } from '@/lib/recommendations';

jest.mock('@marsidev/react-turnstile', () => ({
  Turnstile: ({ onSuccess }: any) => <button type="button" onClick={() => onSuccess('tok')}>turnstile</button>,
}));

const SRC = 'https://blog.example.com/review';
const ARC = 'https://web.archive.org/web/1/review';

describe('source links', () => {
  it('shows the source with its domain and an archived copy, opening safely', () => {
    render(<SourceLinks edge={{ source_url: SRC, archive_url: ARC, source_status: 'live' }} />);
    const src = screen.getByRole('link', { name: /Source/ });
    expect(src).toHaveAttribute('href', SRC);
    expect(src).toHaveTextContent('blog.example.com');
    expect(src).toHaveAttribute('target', '_blank');
    expect(src.getAttribute('rel')).toBe('noopener noreferrer nofollow ugc');
    const copy = screen.getByRole('link', { name: 'Archived copy' });
    expect(copy).toHaveAttribute('href', ARC);
    expect(copy.getAttribute('rel')).toContain('nofollow');
  });

  it('leads with the archive when the source is archived', () => {
    render(<SourceLinks edge={{ source_url: SRC, archive_url: ARC, source_status: 'archived' }} />);
    expect(screen.getByRole('link', { name: /Archived source/ })).toHaveAttribute('href', ARC);
    expect(screen.getByRole('link', { name: 'Original link' })).toHaveAttribute('href', SRC);
    expect(screen.queryByRole('link', { name: /^Source/ })).toBeNull();
  });

  it('shows no link at all for a dead source without an archive', () => {
    render(<SourceLinks edge={{ source_url: SRC, source_status: 'dead-no-archive' }} />);
    expect(screen.getByText('Source unavailable')).toBeInTheDocument();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('never links a non-https url', () => {
    const m = sourceLinkModel({ source_url: 'javascript:alert(1)', archive_url: 'http://x.test' });
    expect(m.primary).toBeNull();
    expect(m.secondary).toBeNull();
  });
});

describe('support callouts (chyron)', () => {
  const settings = { ...CALLOUT_DEFAULTS } as any;

  it('renders the configured copy and links on a slim banner', () => {
    render(<SupportCallouts settings={{ ...settings, 'recommendations.support_heading': 'Back us', 'recommendations.substack_url': 'https://s.example.com' }} />);
    expect(screen.getByText('Back us')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Give once' })).toHaveAttribute('href', CALLOUT_DEFAULTS['recommendations.support_stripe_url']);
    expect(screen.getByRole('link', { name: 'Paid Substack' })).toHaveAttribute('href', CALLOUT_DEFAULTS['recommendations.support_substack_paid_url']);
    expect(screen.getByRole('link', { name: CALLOUT_DEFAULTS['recommendations.substack_heading'] })).toHaveAttribute('href', 'https://s.example.com/');
    expect(screen.queryByRole('button', { name: 'Suggest an update' })).toBeNull();
  });

  it('drops a link that is not https', () => {
    render(<SupportCallouts settings={{ ...settings, 'recommendations.support_stripe_url': 'javascript:alert(1)' }} />);
    expect(screen.queryByRole('link', { name: 'Give once' })).toBeNull();
  });

  it('offers a compact suggest button when suggestions are available', () => {
    const onSuggest = jest.fn();
    render(<SupportCallouts settings={settings} onSuggest={onSuggest} />);
    fireEvent.click(screen.getByRole('button', { name: 'Suggest an update' }));
    expect(onSuggest).toHaveBeenCalled();
  });
});

const nodes: RecNode[] = [
  { id: 'rev', type: 'reviewer', name: 'Reviewer A', indie_status: 'indie', hop: 0 },
  { id: 'auth', type: 'author', name: 'Author B', indie_status: 'indie', hop: 1 },
  { id: 'b1', type: 'book', name: 'Sword Book', author: 'Author B', genre: 'Fantasy', indie_status: 'indie', hop: 2 },
  { id: 'b2', type: 'book', name: 'Space Book', author: 'Author B', genre: 'SF', indie_status: 'small-press', hop: 2 },
];
const edges: RecEdge[] = [
  { id: 'e1', from: 'rev', to: 'b1', relation: 'reviewed-positively', edge_type: 'full-review', source_url: SRC, archive_url: ARC, source_status: 'archived', date_found: '2026-01-01' },
  { id: 'e2', from: 'rev', to: 'b2', relation: 'recommends', edge_type: 'passing-mention', source_url: SRC, source_status: 'dead-no-archive', date_found: '2026-01-01' },
];

const shortlist = [{ reader_type: 'Grimdark fans', items: [{ node_id: 'b1', why: 'Brutal' }] }];

describe('catalogue', () => {
  it('opens on the shortlist when there is one, with source links on the card', () => {
    render(<Catalogue nodes={nodes} edges={edges} shortlist={shortlist} />);
    expect(screen.getByRole('heading', { name: 'Grimdark fans' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Shortlist \(1\)/ })).toHaveAttribute('aria-selected', 'true');
    // archived source: the archive link leads
    expect(screen.getByRole('link', { name: /Archived source/ })).toHaveAttribute('href', ARC);
  });

  it('has no shortlist tab without a shortlist and opens on All Books', () => {
    render(<Catalogue nodes={nodes} edges={edges} />);
    expect(screen.queryByRole('tab', { name: /Shortlist/ })).toBeNull();
    expect(screen.getByRole('tab', { name: /All Books \(2\)/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('Source unavailable')).toBeInTheDocument();
  });

  it('filters by search and genre', () => {
    render(<Catalogue nodes={nodes} edges={edges} />);
    fireEvent.change(screen.getByLabelText('Search books'), { target: { value: 'space' } });
    expect(screen.getByText('1 of 2 books')).toBeInTheDocument();
    expect(screen.queryByText('Sword Book')).toBeNull();
    fireEvent.change(screen.getByLabelText('Search books'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('Genre'), { target: { value: 'Fantasy' } });
    expect(screen.getByText('Sword Book')).toBeInTheDocument();
    expect(screen.queryByText('Space Book')).toBeNull();
  });

  it('lists authors and reviewers on their own tab', () => {
    render(<Catalogue nodes={nodes} edges={edges} />);
    fireEvent.click(screen.getByRole('tab', { name: /Authors & Reviewers \(2\)/ }));
    expect(screen.getByText('Reviewer A')).toBeInTheDocument();
    expect(screen.getByText('Author B')).toBeInTheDocument();
    expect(screen.queryByText('Sword Book')).toBeNull();
  });

  it('hover and focus light a card; click, tap and Enter pin it', () => {
    const onHover = jest.fn();
    const onToggleLock = jest.fn();
    render(<Catalogue nodes={nodes} edges={edges} onHover={onHover} onToggleLock={onToggleLock} />);
    const item = document.getElementById('book-b1')!;
    fireEvent.mouseEnter(item);
    expect(onHover).toHaveBeenLastCalledWith('b1');
    fireEvent.mouseLeave(item);
    expect(onHover).toHaveBeenLastCalledWith(null);
    fireEvent.focus(item);
    expect(onHover).toHaveBeenLastCalledWith('b1');
    fireEvent.click(item);
    expect(onToggleLock).toHaveBeenLastCalledWith('b1');
    fireEvent.keyDown(item, { key: 'Enter' });
    expect(onToggleLock).toHaveBeenCalledTimes(2);
  });

  it('clicking a source link does not pin the card', () => {
    const onToggleLock = jest.fn();
    render(<Catalogue nodes={nodes} edges={edges} onToggleLock={onToggleLock} />);
    fireEvent.click(screen.getByRole('link', { name: /Archived source/ }));
    expect(onToggleLock).not.toHaveBeenCalled();
  });
});

describe('suggestion form', () => {
  it('is hidden without a Turnstile site key', () => {
    const { container } = render(<SuggestionForm nodes={nodes} turnstileSiteKey={null} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('shows people (not books), the privacy notice and a hidden honeypot', () => {
    render(<SuggestionForm nodes={nodes} turnstileSiteKey="site" />);
    expect(screen.getByRole('option', { name: /Reviewer A/ })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /Author B/ })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /Sword Book/ })).toBeNull();
    expect(screen.getByText('We store your suggestion and a hashed IP for spam control.')).toBeInTheDocument();
    expect(document.getElementById('rec-website')!.closest('[aria-hidden="true"]')).not.toBeNull();
  });

  it('submits with the captcha token', async () => {
    const fetchMock = jest.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
    global.fetch = fetchMock as any;
    render(<SuggestionForm nodes={nodes} turnstileSiteKey="site" />);
    fireEvent.change(screen.getByRole('listbox', { name: 'Person' }), { target: { value: 'rev' } });
    fireEvent.change(screen.getByLabelText(/Note/), { target: { value: 'Missing a review' } });
    fireEvent.click(screen.getByText('turnstile'));
    fireEvent.click(screen.getByRole('button', { name: 'Send suggestion' }));
    expect(await screen.findByText('Thank you')).toBeInTheDocument();
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body).toMatchObject({ node_id: 'rev', note: 'Missing a review', captchaToken: 'tok', website: '' });
  });

  it('refuses a non-https link before sending', () => {
    const fetchMock = jest.fn();
    global.fetch = fetchMock as any;
    render(<SuggestionForm nodes={nodes} turnstileSiteKey="site" />);
    fireEvent.change(screen.getByRole('listbox', { name: 'Person' }), { target: { value: 'rev' } });
    fireEvent.change(screen.getByLabelText(/Link/), { target: { value: 'http://x.test' } });
    fireEvent.click(screen.getByText('turnstile'));
    fireEvent.click(screen.getByRole('button', { name: 'Send suggestion' }));
    expect(screen.getByRole('alert')).toHaveTextContent('https://');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
