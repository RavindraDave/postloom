import { compileMjml } from '@postloom/email';
import { Liquid } from 'liquidjs';
import { describe, expect, it } from 'vitest';
import {
  collectAssetIds,
  collectFields,
  MAX_UNSUBSCRIBE_TEXT,
  unsubscribeLine,
  usesDesignBlocks,
  senderSignatureSchema,
  signatureFromStored,
  signatureToStored,
  writeDocumentSchema,
  type WriteDocument,
} from './document';
import { paymentReminder } from './fixtures';
import {
  conditionHolds,
  DEFAULT_BRAND,
  lookFromBrand,
  safeHref,
  writeDocumentToMjml,
} from './to-mjml';

// Mirrors the personalisation settings planned for the sending engine:
// every output is HTML-escaped and unknown filters are errors.
/** The same document as a centred card, the newsletter layout. */
const asCard = (doc: WriteDocument): WriteDocument => ({
  ...doc,
  attrs: { ...doc.attrs, layout: 'card' },
});

const liquid = new Liquid({ outputEscape: 'escape', strictFilters: true, ownPropertyOnly: true });

async function personalise(doc: WriteDocument, row: Record<string, string>): Promise<string> {
  const { html } = await compileMjml(writeDocumentToMjml(doc));
  return (await liquid.parseAndRender(html, { row })) as string;
}

describe('writeDocumentToMjml', () => {
  it('produces MJML that compiles cleanly', async () => {
    const result = await compileMjml(writeDocumentToMjml(paymentReminder));

    expect(result.warnings).toEqual([]);
    expect(result.html).toContain('Pay now');
    expect(result.html).toContain('{{ row["First Name"] | default: "there" }}');
  });

  it('fills in each recipient’s details after compiling', async () => {
    const html = await personalise(paymentReminder, {
      'First Name': 'Rahul',
      'Invoice No': 'INV-1041',
      Amount: '₹ 18,400',
    });

    expect(html).toContain('Dear Rahul,');
    expect(html).toContain('invoice INV-1041 for ₹ 18,400');
    expect(html).not.toContain('{{');
  });

  it('uses the fallback when a detail is empty', async () => {
    const html = await personalise(paymentReminder, {
      'First Name': '',
      'Invoice No': 'X',
      Amount: '1',
    });

    expect(html).toContain('Dear there,');
  });

  it('escapes spreadsheet values so they cannot inject HTML', async () => {
    const html = await personalise(paymentReminder, {
      'First Name': '<img src=x onerror=alert(1)>',
      'Invoice No': 'X',
      Amount: '1',
    });

    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).not.toContain('<img src=x');
  });

  it('never turns typed text into personalisation code', async () => {
    const doc: WriteDocument = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'text', text: 'Price: {{ row["Secret"] }} {% raw %}' }],
        },
      ],
    };

    const html = await personalise(doc, { Secret: 'LEAKED' });

    expect(html).not.toContain('LEAKED');
    expect(html).toContain('Price:');
  });

  it('escapes typed HTML', () => {
    const mjml = writeDocumentToMjml({
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: '<script>alert(1)</script>' }] },
      ],
    });

    expect(mjml).not.toContain('<script>');
    expect(mjml).toContain('&lt;script&gt;');
  });

  it('keeps only web and email links', () => {
    const mjml = writeDocumentToMjml({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: 'safe',
              marks: [{ type: 'link', attrs: { href: 'https://example.com/a?b=1' } }],
            },
            {
              type: 'text',
              text: 'unsafe',
              marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }],
            },
          ],
        },
        { type: 'button', attrs: { label: 'Go', href: 'file:///etc/passwd' } },
      ],
    });

    expect(mjml).toContain('href="https://example.com/a?b=1"');
    expect(mjml).not.toContain('javascript:');
    expect(mjml).not.toContain('file:');
  });

  it.each([
    ['letter', paymentReminder],
    ['card', asCard(paymentReminder)],
  ])('ignores unsafe brand values (%s)', (_layout, doc) => {
    const mjml = writeDocumentToMjml(doc, {
      primaryColor: 'red" onload="x',
      backgroundColor: '#FFFFFF',
      fontFamily: 'Arial"><mj-raw>',
    });

    expect(mjml).not.toContain('onload');
    expect(mjml).not.toContain('"><mj-raw>');
  });
});

describe('safeHref', () => {
  it.each([
    ['https://example.com', 'https://example.com/'],
    ['mailto:help@example.com', 'mailto:help@example.com'],
    ['javascript:alert(1)', null],
    ['data:text/html,hi', null],
    ['not a url', null],
  ])('%s -> %s', (input, expected) => {
    expect(safeHref(input)).toBe(expected);
  });
});

describe('writeDocumentSchema', () => {
  it('accepts the prototype letter', () => {
    expect(writeDocumentSchema.safeParse(paymentReminder).success).toBe(true);
  });

  it.each(['Name"]}}{{ evil', "O'Brien", 'Total %', '<b>'])(
    'rejects field names that could break out of personalisation: %s',
    (name) => {
      const doc = {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'field', attrs: { name } }] }],
      };
      expect(writeDocumentSchema.safeParse(doc).success).toBe(false);
    },
  );

  it('rejects unknown node types', () => {
    const doc = { type: 'doc', content: [{ type: 'iframe', attrs: { src: 'https://x' } }] };
    expect(writeDocumentSchema.safeParse(doc).success).toBe(false);
  });
});

describe('collectFields', () => {
  it('lists each detail once, in order of use', () => {
    expect(collectFields(paymentReminder)).toEqual(['First Name', 'Invoice No', 'Amount']);
  });
});

describe('formatting', () => {
  const doc: WriteDocument = {
    type: 'doc',
    content: [
      { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'September' }] },
      {
        type: 'bulletList',
        content: [
          {
            type: 'listItem',
            content: [
              {
                type: 'paragraph',
                content: [
                  { type: 'text', text: 'Due ', marks: [{ type: 'italic' }] },
                  { type: 'field', attrs: { name: 'Due Date' } },
                ],
              },
            ],
          },
          {
            type: 'listItem',
            content: [
              {
                type: 'paragraph',
                content: [{ type: 'text', text: 'Late fee', marks: [{ type: 'underline' }] }],
              },
            ],
          },
        ],
      },
      { type: 'paragraph' },
    ],
  };

  it('renders headings, lists and marks', async () => {
    const mjml = writeDocumentToMjml(asCard(doc));
    expect(mjml).toContain('font-size="22px"');
    expect(mjml).toContain('<ul');
    expect(mjml).toContain('<em>Due </em>');
    expect(mjml).toContain('<u>Late fee</u>');
    expect((await compileMjml(mjml)).warnings).toEqual([]);
  });

  it('finds details used inside lists', () => {
    expect(collectFields(doc)).toEqual(['Due Date']);
  });
});

describe('STARTER_LETTER', () => {
  it('is valid and compiles cleanly', async () => {
    const { STARTER_LETTER } = await import('./starters');
    expect(writeDocumentSchema.safeParse(STARTER_LETTER).success).toBe(true);
    expect((await compileMjml(writeDocumentToMjml(STARTER_LETTER))).warnings).toEqual([]);
  });
});

describe('preview mode', () => {
  it('shows personal details as readable placeholders instead of code', () => {
    const mjml = writeDocumentToMjml(paymentReminder, undefined, 'placeholder');
    expect(mjml).toContain('Dear [First Name],');
    expect(mjml).not.toContain('{{');
  });
});

describe('alignment, numbered lists and dividers', () => {
  it('renders them as email-safe MJML', async () => {
    const doc = writeDocumentSchema.parse({
      type: 'doc',
      content: [
        {
          type: 'heading',
          attrs: { level: 1, textAlign: 'center' },
          content: [{ type: 'text', text: 'Hello' }],
        },
        {
          type: 'paragraph',
          attrs: { textAlign: 'right' },
          content: [{ type: 'text', text: 'Right' }],
        },
        {
          type: 'orderedList',
          attrs: { start: 2 },
          content: [
            {
              type: 'listItem',
              content: [
                { type: 'paragraph', content: [{ type: 'field', attrs: { name: 'Item' } }] },
                {
                  type: 'bulletList',
                  content: [
                    {
                      type: 'listItem',
                      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Sub' }] }],
                    },
                  ],
                },
              ],
            },
          ],
        },
        { type: 'horizontalRule' },
      ],
    });
    const mjml = writeDocumentToMjml(asCard(doc));
    expect(mjml).toContain('align="center"');
    expect(mjml).toContain('align="right"');
    expect(mjml).toContain('<ol start="2"');
    expect(mjml).toContain('<ul');
    expect(mjml).toContain('<mj-divider');
    expect(collectFields(doc)).toEqual(['Item']);
    const { warnings } = await compileMjml(mjml);
    expect(warnings).toEqual([]);
  });

  it('refuses lists nested too deeply', () => {
    let list: unknown = { type: 'paragraph', content: [{ type: 'text', text: 'x' }] };
    for (let depth = 0; depth < 6; depth++) {
      list = {
        type: 'bulletList',
        content: [{ type: 'listItem', content: [{ type: 'paragraph' }, list] }],
      };
    }
    expect(writeDocumentSchema.safeParse({ type: 'doc', content: [list] }).success).toBe(false);
  });
});

describe('pictures and logo', () => {
  const withPicture = writeDocumentSchema.parse({
    type: 'doc',
    content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'Hello' }] },
      {
        type: 'image',
        attrs: {
          assetId: 'a1b2',
          alt: 'Our shop',
          width: 480,
          align: 'left',
          href: 'https://shop.example.org',
        },
      },
      {
        type: 'image',
        attrs: { assetId: 'c3d4', alt: '', width: 200, href: 'javascript:alert(1)' },
      },
    ],
  });

  it('sends pictures inside the email and links them only to safe addresses', async () => {
    const mjml = writeDocumentToMjml(asCard(withPicture), {
      ...DEFAULT_BRAND,
      logo: { assetId: 'logo1', width: 400, alt: 'Brightlane' },
    });
    expect(mjml).toContain('src="cid:a1b2@postloom"');
    expect(mjml).toContain(
      'alt="Our shop" width="480px" align="left" href="https://shop.example.org/"',
    );
    expect(mjml).toContain('src="cid:c3d4@postloom" alt="" width="200px" align="center" padding');
    expect(mjml).not.toContain('javascript');
    // The logo comes first and is kept small.
    expect(mjml.indexOf('logo1@postloom')).toBeLessThan(mjml.indexOf('a1b2@postloom'));
    expect(mjml).toContain('alt="Brightlane" width="200px"');
    expect(collectAssetIds(withPicture)).toEqual(['a1b2', 'c3d4']);
    const { warnings } = await compileMjml(mjml);
    expect(warnings).toEqual([]);
  });

  it('uses app addresses for previews', () => {
    const mjml = writeDocumentToMjml(
      withPicture,
      DEFAULT_BRAND,
      'placeholder',
      (id) => `app://postloom/assets/${id}`,
    );
    expect(mjml).toContain('src="app://postloom/assets/a1b2"');
  });

  it('refuses picture ids that could break out of the address', () => {
    expect(
      writeDocumentSchema.safeParse({
        type: 'doc',
        content: [{ type: 'image', attrs: { assetId: '"><script>', alt: '', width: 100 } }],
      }).success,
    ).toBe(false);
    const mjml = writeDocumentToMjml(withPicture, {
      ...DEFAULT_BRAND,
      logo: { assetId: '"><x', width: 10, alt: '' },
    });
    expect(mjml).not.toContain('"><x');
  });
});

describe('Design mode blocks', () => {
  const para = (text: string) => ({
    type: 'paragraph' as const,
    content: [{ type: 'text' as const, text }],
  });
  const design = writeDocumentSchema.parse({
    type: 'doc',
    content: [
      para('Hello'),
      {
        type: 'columns',
        content: [
          { type: 'column', content: [para('Left side')] },
          {
            type: 'column',
            content: [
              { type: 'button', attrs: { label: 'Book', href: 'https://example.org/book' } },
            ],
          },
        ],
      },
      {
        type: 'table',
        attrs: { striped: true },
        content: [
          {
            type: 'tableRow',
            content: [
              { type: 'tableHeader', content: [para('Item')] },
              { type: 'tableHeader', content: [para('Price')] },
            ],
          },
          {
            type: 'tableRow',
            content: [
              { type: 'tableCell', content: [para('Tea')] },
              {
                type: 'tableCell',
                content: [
                  { type: 'paragraph', content: [{ type: 'field', attrs: { name: 'Price' } }] },
                ],
              },
            ],
          },
          {
            type: 'tableRow',
            content: [{ type: 'tableCell', attrs: { colspan: 2 }, content: [para('Thank you')] }],
          },
        ],
      },
      {
        type: 'conditional',
        attrs: { field: 'Discount', op: 'notEmpty' },
        content: [
          {
            type: 'paragraph',
            content: [
              { type: 'text', text: 'Your discount: ' },
              { type: 'field', attrs: { name: 'Discount' } },
            ],
          },
        ],
      },
      {
        type: 'conditional',
        attrs: { field: 'Plan', op: 'equals', value: 'Gold' },
        content: [para('Gold members get free delivery.')],
      },
      { type: 'spacer', attrs: { height: 24 } },
      { type: 'footer', content: [{ type: 'text', text: '12 High Street, Pune' }] },
    ],
  });

  it('compiles cleanly, with columns in their own section', async () => {
    const mjml = writeDocumentToMjml(asCard(design));
    expect(mjml.match(/<mj-section/g)).toHaveLength(3);
    expect(mjml).toContain('<mj-column padding="0 8px">');
    expect(mjml).toContain('<mj-table');
    expect(mjml).toContain('colspan="2"');
    expect(mjml).toContain('background-color:#F6F7F9');
    expect(mjml).toContain('<mj-spacer height="24px" />');
    const { warnings } = await compileMjml(mjml);
    expect(warnings).toEqual([]);
  });

  it('shows "show only if" parts only to the right people when sending', async () => {
    const { html } = await compileMjml(writeDocumentToMjml(design));
    const engine = new Liquid({
      outputEscape: 'escape',
      strictFilters: true,
      ownPropertyOnly: true,
    });
    const render = (row: Record<string, string>) =>
      engine.parseAndRender(html, { row }) as Promise<string>;

    const gold = await render({ Price: '2', Discount: '10%', Plan: ' gold ' });
    expect(gold).toContain('Your discount: 10%');
    expect(gold).toContain('Gold members get free delivery.');

    const plain = await render({ Price: '2', Discount: '', Plan: 'Silver' });
    expect(plain).not.toContain('Your discount');
    expect(plain).not.toContain('Gold members');
  });

  it('decides the same way with example values in the preview', () => {
    const preview = writeDocumentToMjml(design, DEFAULT_BRAND, {
      values: { Price: '2', Discount: '', Plan: 'GOLD' },
    });
    expect(preview).not.toContain('Your discount');
    expect(preview).toContain('Gold members get free delivery.');
    expect(preview).not.toContain('{%');
    expect(
      conditionHolds({ field: 'Plan', op: 'notEquals', value: 'Gold' }, { Plan: 'gold' }),
    ).toBe(false);
    expect(conditionHolds({ field: 'X', op: 'isEmpty' }, {})).toBe(true);
  });

  it('shows every part in placeholder previews and tests', () => {
    const mjml = writeDocumentToMjml(design, DEFAULT_BRAND, 'placeholder');
    expect(mjml).toContain('Your discount: [Discount]');
    expect(mjml).toContain('Gold members');
    expect(mjml).not.toContain('{%');
  });

  it('knows which details and blocks the design uses', () => {
    expect(collectFields(design)).toEqual(['Price', 'Discount', 'Plan']);
    expect(usesDesignBlocks(design)).toBe(true);
    expect(usesDesignBlocks(paymentReminder)).toBe(false);
  });

  it('needs a value for "is exactly" rules, and refuses unsafe values', () => {
    const rule = (attrs: object) =>
      writeDocumentSchema.safeParse({
        type: 'doc',
        content: [{ type: 'conditional', attrs, content: [para('x')] }],
      }).success;
    expect(rule({ field: 'Plan', op: 'equals' })).toBe(false);
    expect(rule({ field: 'Plan', op: 'equals', value: 'Gold" or 1' })).toBe(false);
    expect(rule({ field: 'Plan', op: 'equals', value: 'Gold' })).toBe(true);
  });
});

describe('layouts and the template’s own look', () => {
  it('sends a letter that fills the reader’s window, like a typed email', async () => {
    const mjml = writeDocumentToMjml(paymentReminder);
    expect(mjml).not.toContain('<mj-section');
    expect(mjml).not.toContain('background-color="#F4F5F7"');

    const { html, warnings } = await compileMjml(mjml);
    expect(warnings).toEqual([]);
    expect(html).not.toContain('max-width:600px');
    expect(html).toContain('<p style="margin:0 0 14px">Dear {{ row["First Name"]');
    // The button is a table, so it shows in Outlook too.
    expect(html).toContain('role="presentation"');
    expect(html).toContain('Pay now</a>');

    const personal = (await liquid.parseAndRender(html, {
      row: { 'First Name': 'Rahul', 'Invoice No': 'INV-1041', Amount: '₹ 18,400' },
    })) as string;
    expect(personal).toContain('Dear Rahul,');
  });

  it('keeps the centred card when a template asks for it', async () => {
    const { html } = await compileMjml(writeDocumentToMjml(asCard(paymentReminder)));
    expect(html).toContain('max-width:600px');
  });

  it('puts columns side by side, one under the other on phones', async () => {
    const doc = writeDocumentSchema.parse({
      type: 'doc',
      content: [
        {
          type: 'columns',
          attrs: { count: 2 },
          content: [
            {
              type: 'column',
              content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Left' }] }],
            },
            {
              type: 'column',
              content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Right' }] }],
            },
          ],
        },
      ],
    });
    const { html, warnings } = await compileMjml(writeDocumentToMjml(doc));
    expect(warnings).toEqual([]);
    expect(html).toContain('class="pl-column" valign="top" width="50%"');
    expect(html).toContain('@media only screen and (max-width:480px)');
  });

  it('uses the template’s font, size and colour over the sender’s', () => {
    const doc: WriteDocument = {
      ...paymentReminder,
      attrs: { fontFamily: 'Georgia, Times, serif', textSize: 'small', primaryColor: '#8A1C1C' },
    };
    const mjml = writeDocumentToMjml(doc, {
      ...DEFAULT_BRAND,
      fontFamily: 'Verdana, Geneva, sans-serif',
    });
    expect(mjml).toContain('font-family:Georgia, Times, serif;font-size:14px');
    expect(mjml).not.toContain('Verdana');
    expect(mjml).toContain('background-color:#8A1C1C');
  });

  it('follows the sender for anything the template leaves alone', () => {
    const mjml = writeDocumentToMjml(asCard(paymentReminder), {
      ...DEFAULT_BRAND,
      primaryColor: '#0E6B66',
      backgroundColor: '#FFFFFF',
    });
    expect(mjml).toContain('background-color="#0E6B66"');
    expect(mjml).toContain('font-size="16px"');
  });

  it('colours the area around a card, and can leave the sender’s logo out', () => {
    const brand = { ...DEFAULT_BRAND, logo: { assetId: 'logo1', width: 120, alt: 'Brightlane' } };
    const doc: WriteDocument = {
      ...paymentReminder,
      attrs: { layout: 'card', backgroundColor: '#EEF3F8', showLogo: false },
    };
    const mjml = writeDocumentToMjml(doc, brand);
    expect(mjml).toContain('<mj-body background-color="#EEF3F8">');
    expect(mjml).not.toContain('logo1');
    expect(writeDocumentToMjml(paymentReminder, brand)).toContain('logo1@postloom');
  });

  it('accepts only known fonts and real colours', () => {
    const withLook = (attrs: unknown) =>
      writeDocumentSchema.safeParse({ type: 'doc', attrs, content: [] }).success;
    expect(withLook({ layout: 'card', fontFamily: 'Arial, Helvetica, sans-serif' })).toBe(true);
    expect(withLook({ fontFamily: 'Comic Sans"><x' })).toBe(false);
    expect(withLook({ primaryColor: 'red;background:url(x)' })).toBe(false);
    expect(withLook({ layout: 'poster' })).toBe(false);
  });
});

describe('detail formats', () => {
  const doc = writeDocumentSchema.parse({
    type: 'doc',
    attrs: { detailFormats: { 'Due Date': 'date-long', Amount: 'money-inr' } },
    content: [
      {
        type: 'paragraph',
        content: [
          { type: 'field', attrs: { name: 'Amount' } },
          { type: 'text', text: ' by ' },
          { type: 'field', attrs: { name: 'Due Date' } },
        ],
      },
      {
        type: 'conditional',
        attrs: { field: 'Due Date', op: 'equals', value: '2026-10-01' },
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Due this week' }] }],
      },
    ],
  });

  it('previews example details in their formats', () => {
    const mjml = writeDocumentToMjml(doc, DEFAULT_BRAND, {
      values: { Amount: '124000', 'Due Date': '2026-10-01' },
    });
    expect(mjml).toContain('₹1,24,000.00 by 1 October 2026');
    // "Show only if" still decides on the value as it is in the list.
    expect(mjml).toContain('Due this week');
  });

  it('accepts only known formats', () => {
    expect(
      writeDocumentSchema.safeParse({
        type: 'doc',
        attrs: { detailFormats: { Amount: 'money-btc' } },
        content: [],
      }).success,
    ).toBe(false);
  });
});

describe('table formatting', () => {
  const cell = (text: string, attrs?: Record<string, unknown>, align?: 'right' | 'center') => ({
    type: 'tableCell',
    ...(attrs && { attrs }),
    content: [
      {
        type: 'paragraph',
        ...(align && { attrs: { textAlign: align } }),
        content: [{ type: 'text', text }],
      },
    ],
  });
  const headerCell = (text: string, attrs?: Record<string, unknown>) => ({
    ...cell(text, attrs),
    type: 'tableHeader',
  });
  const invoice = (tableAttrs: Record<string, unknown>) =>
    writeDocumentSchema.parse({
      type: 'doc',
      content: [
        {
          type: 'table',
          attrs: tableAttrs,
          content: [
            {
              type: 'tableRow',
              content: [
                headerCell('Item', { colwidth: [300] }),
                headerCell('Amount', { colwidth: [100] }),
              ],
            },
            { type: 'tableRow', content: [cell('Design'), cell('₹12,400', undefined, 'right')] },
          ],
        },
      ],
    });

  it('keeps the columns at the widths set in the editor, for Outlook too', async () => {
    const { html, warnings } = await compileMjml(writeDocumentToMjml(invoice({})));
    expect(warnings).toEqual([]);
    expect(html).toContain('width="75%"');
    expect(html).toContain('width="25%"');
  });

  it('lines amounts up on the right', async () => {
    const { html } = await compileMjml(writeDocumentToMjml(invoice({})));
    expect(html).toMatch(/text-align:right[^>]*>₹12,400/);
  });

  it('draws a full grid in the chosen colour, with roomy cells', async () => {
    const { html } = await compileMjml(
      writeDocumentToMjml(invoice({ borders: 'grid', borderColor: '#2F5D8C', spacing: 'roomy' })),
    );
    expect(html).toContain('border:1px solid #2F5D8C');
    expect(html).toContain('padding:12px 14px');
  });

  it('leaves the lines out when asked', () => {
    const mjml = writeDocumentToMjml(invoice({ borders: 'none' }));
    expect(mjml).not.toContain('border-bottom');
    expect(mjml).not.toContain('border:1px');
  });

  it('colours the header row with readable text, and single cells', () => {
    const dark = writeDocumentToMjml(invoice({ headerColor: '#0E6B66' }));
    expect(dark).toContain('background-color:#0E6B66;color:#FFFFFF');
    const light = writeDocumentToMjml(invoice({ headerColor: '#F3EFE7' }));
    expect(light).toContain('background-color:#F3EFE7;color:#222222');

    const doc = writeDocumentSchema.parse({
      type: 'doc',
      content: [
        {
          type: 'table',
          content: [
            {
              type: 'tableRow',
              content: [cell('Total', { background: '#FFF4CC', valign: 'middle' })],
            },
          ],
        },
      ],
    });
    const mjml = writeDocumentToMjml(doc);
    expect(mjml).toContain('vertical-align:middle;background-color:#FFF4CC');
  });

  it('can be only as wide as its contents, in both layouts', () => {
    expect(writeDocumentToMjml(invoice({ fit: true }))).not.toContain('width="100%"');
    expect(writeDocumentToMjml(asCard(invoice({ fit: true })))).toContain('<mj-table width="auto"');
  });

  it('looks as it always did when nothing is set', () => {
    const mjml = writeDocumentToMjml(invoice({}));
    expect(mjml).toContain('border-bottom:2px solid #DDDDDD');
    expect(mjml).toContain('border-bottom:1px solid #EEEEEE');
    expect(mjml).toContain('padding:8px 10px');
  });

  it('refuses colours that could break out of the style', () => {
    expect(
      writeDocumentSchema.safeParse({
        type: 'doc',
        content: [
          {
            type: 'table',
            attrs: { headerColor: 'red;background:url(x)' },
            content: [{ type: 'tableRow', content: [cell('x')] }],
          },
        ],
      }).success,
    ).toBe(false);
  });
});

describe('text colour, highlight and preview text', () => {
  const doc = writeDocumentSchema.parse({
    type: 'doc',
    attrs: { previewText: 'Your invoice {{Invoice No}} is ready' },
    content: [
      {
        type: 'paragraph',
        content: [
          {
            type: 'text',
            text: 'Overdue',
            marks: [{ type: 'textColor', attrs: { color: '#B42318' } }],
          },
          { type: 'text', text: ' ' },
          {
            type: 'text',
            text: 'today',
            marks: [{ type: 'highlight', attrs: { color: '#FFF4A3' } }],
          },
        ],
      },
    ],
  });

  it('colours and highlights text with inline styles', () => {
    const mjml = writeDocumentToMjml(doc);
    expect(mjml).toContain('<span style="color:#B42318">Overdue</span>');
    expect(mjml).toContain('<span style="background-color:#FFF4A3">today</span>');
  });

  it('fills in details in the preview text for each person', async () => {
    const html = await personalise(doc, { 'Invoice No': 'INV-7<b>' });
    expect(html).toContain('Your invoice INV-7&lt;b&gt; is ready');
    expect(writeDocumentToMjml(asCard(doc), DEFAULT_BRAND, 'placeholder')).toContain(
      '<mj-preview>Your invoice [Invoice No] is ready</mj-preview>',
    );
  });

  it('leaves the preview out when there is none', () => {
    expect(writeDocumentToMjml({ ...doc, attrs: {} })).not.toContain('mj-preview');
  });

  it('keeps typed braces in the preview text from becoming Liquid', async () => {
    const html = await personalise(
      { ...doc, attrs: { previewText: '{% raw %}{{ row.secret }}' } },
      { secret: 'leaked' },
    );
    expect(html).not.toContain('leaked');
  });

  it('accepts only #RRGGBB colours', () => {
    const coloured = (color: string) =>
      writeDocumentSchema.safeParse({
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [
              { type: 'text', text: 'x', marks: [{ type: 'textColor', attrs: { color } }] },
            ],
          },
        ],
      }).success;
    expect(coloured('#0E6B66')).toBe(true);
    expect(coloured('red;background:url(x)')).toBe(false);
  });
});

describe('sender signatures', () => {
  const signature = senderSignatureSchema.parse({
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        content: [{ type: 'text', text: 'Asha Kapoor', marks: [{ type: 'bold' }] }],
      },
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'Accounts, R2D <Solutions>' },
          { type: 'hardBreak' },
          {
            type: 'text',
            text: '{{ row.secret }}',
            marks: [{ type: 'textColor', attrs: { color: '#2F5D8C' } }],
          },
        ],
      },
    ],
  });
  const look = lookFromBrand(null, '', signature);
  const doc = writeDocumentSchema.parse({
    type: 'doc',
    content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'Thanks for your order.' }] },
      { type: 'signature' },
      { type: 'paragraph', content: [{ type: 'text', text: 'P.S. See you soon' }] },
    ],
  });

  it('puts the formatted signature where the Signature block is', () => {
    const mjml = writeDocumentToMjml(doc, look);
    const at = mjml.indexOf('<strong>Asha Kapoor</strong>');
    expect(at).toBeGreaterThan(mjml.indexOf('Thanks for your order.'));
    expect(at).toBeLessThan(mjml.indexOf('P.S. See you soon'));
    expect(mjml).toContain('Accounts, R2D &lt;Solutions&gt;<br />');
    expect(writeDocumentToMjml(asCard(doc), look)).toContain('<strong>Asha Kapoor</strong>');
  });

  it('never turns the signature into personalisation', async () => {
    const { html } = await compileMjml(writeDocumentToMjml(doc, look));
    const sent = (await liquid.parseAndRender(html, { row: { secret: 'leaked' } })) as string;
    expect(sent).not.toContain('leaked');
  });

  it('adds nothing where there is no Signature block, or the sender has none', () => {
    const without = { ...doc, content: doc.content.filter((block) => block.type !== 'signature') };
    expect(writeDocumentToMjml(without, look)).not.toContain('Asha Kapoor');
    expect(writeDocumentToMjml(doc, lookFromBrand(null, '', null))).toBe(
      writeDocumentToMjml(without),
    );
  });

  it('reads signatures saved as plain text before they could be formatted', () => {
    expect(signatureFromStored('Asha Kapoor\nAccounts')).toEqual({
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'Asha Kapoor' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'Accounts' }] },
      ],
    });
    expect(signatureFromStored(signatureToStored(signature))).toEqual(signature);
    expect(signatureFromStored('{not json')).toBeNull();
    expect(signatureToStored({ type: 'doc', content: [{ type: 'paragraph' }] })).toBeNull();
  });

  it('keeps personal details out of signatures', () => {
    expect(
      senderSignatureSchema.safeParse({
        type: 'doc',
        content: [
          { type: 'paragraph', content: [{ type: 'field', attrs: { name: 'First Name' } }] },
        ],
      }).success,
    ).toBe(false);
  });
});

describe('the "how to stop these emails" line', () => {
  const LINE = "If you'd rather not get these emails, reply to tell me.";
  const withLine = (doc: WriteDocument, text = LINE): WriteDocument => ({
    ...doc,
    attrs: { ...doc.attrs, unsubscribe: { text } },
  });

  it('is left out unless the template asks for it', async () => {
    expect(unsubscribeLine(paymentReminder)).toBeNull();
    const { html, text } = await compileMjml(writeDocumentToMjml(paymentReminder));
    expect(html).not.toContain('rather not');
    expect(text).not.toContain('rather not');
  });

  it.each([
    ['a letter', (doc: WriteDocument) => doc],
    ['a card', asCard],
  ])('ends %s, in the HTML and the plain-text part', async (_layout, layout) => {
    const doc = withLine(layout(paymentReminder));
    const { html, text, warnings } = await compileMjml(writeDocumentToMjml(doc));
    expect(warnings).toEqual([]);
    expect(html).toContain("If you'd rather not get these emails, reply to tell me.");
    // The last words of the email, after everything the template says.
    expect(text.trimEnd().endsWith(LINE)).toBe(true);
    expect(html.lastIndexOf('rather not')).toBeGreaterThan(html.lastIndexOf('Asha'));
  });

  it('ends a card whose last part is a set of columns', async () => {
    const left = { type: 'paragraph' as const, content: [{ type: 'text' as const, text: 'Left' }] };
    const column = { type: 'column' as const, content: [left] };
    const doc = withLine(
      asCard({ type: 'doc', content: [{ type: 'columns', content: [column, column] }] }),
    );
    const { text, warnings } = await compileMjml(writeDocumentToMjml(doc));
    expect(warnings).toEqual([]);
    expect(text.trimEnd().endsWith(LINE)).toBe(true);
  });

  it('reads the same in the preview, a test email and a real send', async () => {
    const doc = withLine(paymentReminder);
    const values = { 'First Name': 'Rahul' };
    const tail = (text: string) => text.trimEnd().split('\n').at(-1);
    const preview = await compileMjml(writeDocumentToMjml(doc, DEFAULT_BRAND, 'placeholder'));
    const test = await compileMjml(writeDocumentToMjml(doc, DEFAULT_BRAND, { values }));
    const sent = await personalise(doc, values);
    expect(tail(preview.text)).toBe(LINE);
    expect(tail(test.text)).toBe(LINE);
    expect(sent).toContain("If you'd rather not get these emails, reply to tell me.</p>");
  });

  it('is typed words only: no HTML, and no personal details or code', async () => {
    const typed = '<b>Stop</b> & "go" {{First Name}} {% if x %}{{ row["Secret"] }}';
    const doc = withLine(paymentReminder, typed);
    const sent = await personalise(doc, { 'First Name': 'Rahul', Secret: 'hidden', x: '1' });
    expect(sent).toContain(
      '&lt;b&gt;Stop&lt;/b&gt; &amp; "go" &#123;&#123;First Name&#125;&#125; &#123;% if x %&#125;&#123;&#123; row["Secret"] &#125;&#125;',
    );
    expect(sent).not.toContain('<b>Stop</b>');
    expect(sent).not.toContain('hidden');
    for (const mode of ['placeholder', { values: { 'First Name': 'Rahul' } }] as const) {
      const { text } = await compileMjml(writeDocumentToMjml(doc, DEFAULT_BRAND, mode));
      expect(text).toContain('{{First Name}}');
    }
  });

  it('stays on one line, and has to say something', () => {
    expect(unsubscribeLine(withLine(paymentReminder, ' Reply\r\nto \n stop. '))).toBe(
      'Reply to stop.',
    );
    const parse = (text: string) =>
      writeDocumentSchema.safeParse({ ...paymentReminder, attrs: { unsubscribe: { text } } })
        .success;
    expect(parse(LINE)).toBe(true);
    expect(parse('   ')).toBe(false);
    expect(parse('x'.repeat(MAX_UNSUBSCRIBE_TEXT))).toBe(true);
    expect(parse('x'.repeat(MAX_UNSUBSCRIBE_TEXT + 1))).toBe(false);
  });
});
