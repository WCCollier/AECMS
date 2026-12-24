/**
 * Per-reader "Get it on your device" guides (FR-021 Option C).
 *
 * Content comes ONLY from what the FR-021 research (§3) read in official sources. Every step
 * carries `verified`: false for anything that is customary but was NOT confirmed from an official
 * page — the UI shows those with a "not verified" note instead of stating them as fact.
 * Sources are the official pages recorded in docs/feature-requests/FR-021-*.md §3.
 */

export type DeviceLinkSupport =
  /** Offer a link/QR; browser behaviour on this reader is untested ("may not work" shown). */
  | 'untested'
  /** No documented browser/download route: do not offer a link. */
  | 'none';

export interface GuideStep {
  text: string;
  /** false = not confirmed from an official source; shown with a caution. */
  verified: boolean;
  /**
   * 'device-link' marks a step whose only caveat is "the device-link route is untested on this
   * reader". It is hidden once that method has been confirmed working (members' yes answers, see
   * FR-021). Steps without it (USB copy, format support, …) keep their notes regardless.
   */
  about?: 'device-link';
}

/**
 * Ids of the readers whose device link is `'untested'` — these are the verifiable delivery
 * methods. MUST match DEVICE_LINK_METHODS in backend/src/digital-products/device-link-methods.ts
 * (a test pins this list).
 */
export const DEVICE_LINK_METHOD_IDS = [
  'nook-tablet',
  'kobo',
  'pocketbook',
  'boox',
  'apple-books',
  'google-play-books',
  'other',
] as const;

export interface ReaderGuide {
  id: string;
  label: string;
  intro: string;
  steps: GuideStep[];
  deviceLink: DeviceLinkSupport;
  /** Official pages the verified steps come from. */
  sources: { label: string; url: string }[];
}

export const KINDLE_READER_ID = 'kindle';

export const READER_GUIDES: ReaderGuide[] = [
  {
    id: 'nook-glowlight',
    label: 'NOOK GlowLight (e-reader)',
    intro: 'B&N documents transferring your own files by USB or Adobe Digital Editions.',
    steps: [
      { text: 'Download the file below on your computer.', verified: true },
      {
        text: 'Connect the NOOK to the computer with the USB cable. It appears as a new drive.',
        verified: true,
      },
      { text: 'Copy the file into the “My Files” folder on the NOOK.', verified: true },
      {
        text: 'B&N lists EPUB, PDF, PagePerfect, CBZ and PDB as formats NOOK can sideload.',
        verified: true,
      },
    ],
    deviceLink: 'none',
    sources: [
      {
        label: 'B&N: Transfer eBooks to NOOK Device',
        url: 'https://help.barnesandnoble.com/hc/en-us/articles/5400964191771-Transfer-eBooks-to-NOOK-Device',
      },
    ],
  },
  {
    id: 'nook-tablet',
    label: 'NOOK tablet',
    intro: 'B&N documents two ways to get your own files onto a NOOK tablet.',
    steps: [
      {
        text: 'USB: connect the tablet, choose “Transfer files (MTP)”, and drag the file into its storage.',
        verified: true,
      },
      {
        text: 'Or use Dropbox (or any file-sharing app installed on the tablet) to fetch the file.',
        verified: true,
      },
      {
        text: 'Opening the link below in the tablet’s own browser may also work, but we have not tested it.',
        verified: false,
        about: 'device-link',
      },
      {
        text: 'Which file formats the tablet opens is not stated in B&N’s article.',
        verified: false,
      },
    ],
    deviceLink: 'untested',
    sources: [
      {
        label: 'B&N: NOOK Tablet Devices – Sideloading Files',
        url: 'https://help.barnesandnoble.com/hc/en-us/articles/5601646565403-NOOK-Tablet-Devices-Sideloading-Files',
      },
    ],
  },
  {
    id: 'kobo',
    label: 'Kobo',
    intro: 'Kobo documents cloud-folder sync for select models.',
    steps: [
      {
        text: 'Download the file, then put it in the “Apps > Rakuten Kobo” folder of your linked Dropbox (or the Kobo folder in Google Drive).',
        verified: true,
      },
      {
        text: 'Dropbox/Google Drive sync only works on select models and software versions — check Kobo’s help for yours.',
        verified: true,
      },
      {
        text: 'Copying the file over USB is the usual alternative, but we did not check it against Kobo’s help pages.',
        verified: false,
      },
      {
        text: 'Whether the Kobo’s own browser can use the link below is untested.',
        verified: false,
        about: 'device-link',
      },
    ],
    deviceLink: 'untested',
    sources: [
      {
        label: 'Kobo: Add books using Dropbox',
        url: 'https://help.kobo.com/hc/en-us/articles/360033830114-Add-books-to-your-eReader-using-Dropbox',
      },
      {
        label: 'Kobo: Add books using Google Drive',
        url: 'https://help.kobo.com/hc/en-us/articles/15335985512983-Add-books-to-your-eReader-using-Google-Drive',
      },
    ],
  },
  {
    id: 'pocketbook',
    label: 'PocketBook',
    intro: 'PocketBook readers can receive files by email through Send-to-PocketBook.',
    steps: [
      {
        text: 'Download the file below, then email it as an attachment to your reader’s @pbsync.com address from the email address you registered the reader with (that address is trusted by default).',
        verified: true,
      },
      {
        text: 'The file downloads to the reader automatically when it is online (default folder “SendToPb”).',
        verified: true,
      },
      {
        text: 'Copying over USB is the usual alternative, but we did not verify it against PocketBook’s manual.',
        verified: false,
      },
      {
        text: 'Whether the reader’s browser can use the link below is untested.',
        verified: false,
        about: 'device-link',
      },
    ],
    deviceLink: 'untested',
    sources: [
      {
        label: 'PocketBook Verse Pro Color manual — Send-to-PocketBook',
        url: 'https://support.pocketbook-int.com/fw/634K3/u/6.10.2544/manual/User_Manual_Verse_Pro_Color_EN.pdf',
      },
    ],
  },
  {
    id: 'boox',
    label: 'Boox',
    intro: 'Boox documents several ways to move files to the device.',
    steps: [
      {
        text: 'Boox lists cloud sync (Dropbox, Google Drive, OneDrive, WebDAV), BOOXDrop over your network, and its Push/send2boox transfer.',
        verified: true,
      },
      {
        text: 'Download the file, then use one of those routes. Exact steps vary by model — follow Boox’s help for yours.',
        verified: true,
      },
      {
        text: 'Whether the Boox browser can use the link below is untested.',
        verified: false,
        about: 'device-link',
      },
    ],
    deviceLink: 'untested',
    sources: [
      { label: 'Boox: cloud storage', url: 'https://help.boox.com/fa5fa/48481/3c6d7' },
      { label: 'Boox: computer transfer', url: 'https://help.boox.com/fa5fa/48481/36dc4' },
      { label: 'Boox: phone transfer', url: 'https://help.boox.com/fa5fa/48481/0f020' },
    ],
  },
  {
    id: 'apple-books',
    label: 'Apple Books (iPhone / iPad / Mac)',
    intro: 'Apple documents importing your own books on the Mac and opening PDFs on iPhone.',
    steps: [
      {
        text: 'Mac: download the file, then use File > Import in Books (or drag it into the window).',
        verified: true,
      },
      {
        text: 'iPhone/iPad: Books can open PDFs you receive, for example from Mail.',
        verified: true,
      },
      {
        text: 'Opening an EPUB directly on iPhone/iPad from a link or Files is not confirmed in Apple’s pages — try the PDF if the EPUB does not open.',
        verified: false,
      },
    ],
    deviceLink: 'untested',
    sources: [
      {
        label: 'Apple: Import books on Mac',
        url: 'https://support.apple.com/guide/books/import-books-audiobooks-or-pdfs-ibkseed72068/mac',
      },
      {
        label: 'Apple: Read PDFs on iPhone',
        url: 'https://support.apple.com/guide/iphone/read-pdfs-iphab2193d5/ios',
      },
    ],
  },
  {
    id: 'google-play-books',
    label: 'Google Play Books',
    intro: 'Google documents uploading your own PDF and EPUB files.',
    steps: [
      {
        text: 'Upload the downloaded PDF or EPUB in Play Books (web or app).',
        verified: true,
      },
      {
        text: 'On Android you can also email the file to yourself and tap the attachment to open it in Play Books.',
        verified: true,
      },
      {
        text: 'Upload size limits for personal files are not stated on Google’s help page.',
        verified: false,
      },
    ],
    deviceLink: 'untested',
    sources: [
      { label: 'Google: Upload PDF and EPUB files', url: 'https://support.google.com/googleplay/answer/11012086' },
    ],
  },
  {
    id: 'other',
    label: 'Other reader / just download',
    intro: 'Download the file and open or copy it the way your reader or app supports.',
    steps: [
      {
        text: 'Use the Download button in your library, or get a link for the device you will open it on.',
        verified: true,
      },
    ],
    deviceLink: 'untested',
    sources: [],
  },
];
