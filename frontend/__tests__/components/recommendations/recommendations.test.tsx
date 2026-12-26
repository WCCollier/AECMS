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

  it('hover lights a card; the card body and the pin button pin it; focus on the pin button lights it', () => {
    const onHover = jest.fn();
    const onToggleLock = jest.fn();
    render(<Catalogue nodes={nodes} edges={edges} onHover={onHover} onToggleLock={onToggleLock} />);
    const item = document.getElementById('book-b1')!;
    expect(item.tagName).toBe('ARTICLE');
    expect(item).not.toHaveAttribute('role');
    fireEvent.mouseEnter(item);
    expect(onHover).toHaveBeenLastCalledWith('b1');
    fireEvent.mouseLeave(item);
    expect(onHover).toHaveBeenLastCalledWith(null);
    const pin = screen.getByRole('button', { name: 'Pin Sword Book' });
    fireEvent.focus(pin);
    expect(onHover).toHaveBeenLastCalledWith('b1');
    fireEvent.blur(pin);
    expect(onHover).toHaveBeenLastCalledWith(null);
    fireEvent.click(item);
    expect(onToggleLock).toHaveBeenCalledTimes(1);
    fireEvent.click(pin); // the button stops propagation: one toggle, not two
    expect(onToggleLock).toHaveBeenCalledTimes(2);
    expect(onToggleLock).toHaveBeenLastCalledWith('b1');
  });

  it('clicking a source link does not pin the card', () => {
    const onToggleLock = jest.fn();
    render(<Catalogue nodes={nodes} edges={edges} onToggleLock={onToggleLock} />);
    fireEvent.click(screen.getByRole('link', { name: /Archived source/ }));
    expect(onToggleLock).not.toHaveBeenCalled();
  });
});

describe('suggestion form', () => {
  it('shows the default intro directly below the title and the new labels', () => {
    render(<SuggestionForm nodes={nodes} turnstileSiteKey="site" />);
    const h = screen.getByRole('heading', { name: 'Suggest a recommendation' });
    expect(h.nextElementSibling).toHaveTextContent(CALLOUT_DEFAULTS['recommendations.suggestion_intro']);
    expect(CALLOUT_DEFAULTS['recommendations.suggestion_intro']).toBe("Found a new or updated recommendation from someone already in this graph? We'll check it out! Tell us where to find that person's recommendation and we'll go read it and update the graph.");
    expect(screen.getByLabelText("Recommended book's title")).toBeInTheDocument();
    expect(screen.getByLabelText("Recommended book's author")).toBeInTheDocument();
    expect(screen.getByLabelText('Being recommended by')).toBeInTheDocument();
    const url = screen.getByLabelText(/Where to find the recommendation/);
    expect(url).toHaveAttribute('id', 'rec-url');
    const label = document.querySelector('label[for="rec-url"]')!;
    expect(label.querySelector('em')).toHaveTextContent('recommendation');
    expect(label).toHaveTextContent('Where to find the recommendation (not the book itself!) - (https://)');
  });

  it('shows custom intro as plain text and falls back when blank', () => {
    const { unmount } = render(<SuggestionForm nodes={nodes} turnstileSiteKey="site" intro="Custom <b>words</b>" />);
    expect(screen.getByRole('heading', { name: 'Suggest a recommendation' }).nextElementSibling).toHaveTextContent('Custom <b>words</b>');
    unmount();
    render(<SuggestionForm nodes={nodes} turnstileSiteKey="site" intro="   " />);
    expect(screen.getByText(/Found a new or updated recommendation/)).toBeInTheDocument();
  });

  const fill = (over: Record<string, string> = {}) => {
    const v = { title: 'New Book', author: 'Some Author', by: 'Reviewer A', url: 'https://blog.example.com/post', ...over };
    fireEvent.change(screen.getByLabelText("Recommended book's title"), { target: { value: v.title } });
    fireEvent.change(screen.getByLabelText("Recommended book's author"), { target: { value: v.author } });
    fireEvent.change(screen.getByLabelText('Being recommended by'), { target: { value: v.by } });
    fireEvent.change(screen.getByLabelText(/Where to find the recommendation/), { target: { value: v.url } });
  };
  const send = () => {
    fireEvent.click(screen.getByText('turnstile'));
    fireEvent.click(screen.getByRole('button', { name: 'Send suggestion' }));
  };

  it('is hidden without a Turnstile site key', () => {
    const { container } = render(<SuggestionForm nodes={nodes} turnstileSiteKey={null} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('offers graph people (not books) as a datalist, keeps free typing, shows privacy notice and hidden honeypots', () => {
    render(<SuggestionForm nodes={nodes} turnstileSiteKey="site" />);
    const options = Array.from(document.querySelectorAll('#rec-anchor-names option')).map((o) => (o as HTMLOptionElement).value);
    expect(options).toEqual(['Author B', 'Reviewer A']);
    const input = screen.getByLabelText('Being recommended by');
    expect(input).toHaveAttribute('list', 'rec-anchor-names');
    expect(input).toHaveAttribute('maxlength', '150');
    expect(screen.getByLabelText("Recommended book's title")).toHaveAttribute('maxlength', '200');
    expect(screen.getByLabelText("Recommended book's author")).toHaveAttribute('maxlength', '150');
    expect(screen.getByLabelText(/Where to find the recommendation/)).toHaveAttribute('maxlength', '2048');
    expect(screen.queryByLabelText(/Note/)).toBeNull();
    expect(screen.getByText(/We store your suggestion and a hashed IP for spam control/)).toBeInTheDocument();
    expect(document.getElementById('rec-website')!.closest('[aria-hidden="true"]')).not.toBeNull();
    expect(document.getElementById('rec-company')!.closest('[aria-hidden="true"]')).not.toBeNull();
  });

  it('submits the four pointer fields with the captcha token and explains the review queue', async () => {
    const fetchMock = jest.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
    global.fetch = fetchMock as any;
    render(<SuggestionForm nodes={nodes} turnstileSiteKey="site" />);
    fill({ by: 'Someone not in the graph' });
    send();
    expect(await screen.findByText('Thank you')).toBeInTheDocument();
    expect(screen.getByText(/queued for automated review against the existing graph/)).toBeInTheDocument();
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body).toEqual({
      book_title: 'New Book',
      author_name: 'Some Author',
      recommended_by: 'Someone not in the graph',
      reference_url: 'https://blog.example.com/post',
      captchaToken: 'tok',
      website: '',
      company: '',
    });
    expect(body).not.toHaveProperty('note');
  });

  it('refuses a non-https link before sending', () => {
    const fetchMock = jest.fn();
    global.fetch = fetchMock as any;
    render(<SuggestionForm nodes={nodes} turnstileSiteKey="site" />);
    fill({ url: 'http://x.test' });
    send();
    expect(screen.getByRole('alert')).toHaveTextContent('https://');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('requires every field before sending', () => {
    const fetchMock = jest.fn();
    global.fetch = fetchMock as any;
    render(<SuggestionForm nodes={nodes} turnstileSiteKey="site" />);
    fill({ title: '   ' });
    send();
    expect(screen.getByRole('alert')).toHaveTextContent("book's title, its author");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    [400, { message: 'URL shorteners are not accepted. Please paste the full link.' }, 'URL shorteners are not accepted'],
    [409, { message: 'This recommendation pointer has already been suggested.' }, 'already been suggested'],
    [429, { message: 'Too many suggestions. Please try again later.' }, 'Too many suggestions'],
    [409, {}, 'already been suggested or is already in the graph'],
    [429, {}, 'Too many suggestions from your connection'],
    [400, { message: ['reference_url must be shorter'] }, 'reference_url must be shorter'],
  ])('shows an inline error for %s', async (status, body, expected) => {
    global.fetch = jest.fn().mockResolvedValue({ ok: false, status, json: async () => body }) as any;
    render(<SuggestionForm nodes={nodes} turnstileSiteKey="site" />);
    fill();
    send();
    expect(await screen.findByRole('alert')).toHaveTextContent(expected);
    expect(screen.queryByText('Thank you')).toBeNull();
  });
});
