import { describe, expect, it } from 'vitest';
import { parseAddressList } from './address-list';

describe('parseAddressList', () => {
  it('reads addresses separated by commas, semicolons, spaces and new lines', () => {
    expect(
      parseAddressList(
        'asha@example.com, ben@example.com;cara@example.com dan@example.com\n\r\neve@example.com',
      ),
    ).toEqual({
      valid: [
        'asha@example.com',
        'ben@example.com',
        'cara@example.com',
        'dan@example.com',
        'eve@example.com',
      ],
      invalid: [],
    });
  });

  it('reads "Name <address>" the way email programs copy people', () => {
    expect(
      parseAddressList(
        'Asha Kapoor <Asha@Example.com>, "Mehta, Rahul" <rahul@example.com>; <cara@example.com>\n\'dan@example.com\'',
      ),
    ).toEqual({
      valid: ['asha@example.com', 'rahul@example.com', 'cara@example.com', 'dan@example.com'],
      invalid: [],
    });
  });

  it('keeps addresses typed before a name when only spaces separate them', () => {
    expect(parseAddressList('ben@example.com Asha Kapoor <asha@example.com>').valid).toEqual([
      'ben@example.com',
      'asha@example.com',
    ]);
  });

  it('lower-cases, and counts an address typed twice once', () => {
    expect(parseAddressList('ASHA@example.com\nasha@EXAMPLE.com  mailto:asha@example.com')).toEqual(
      {
        valid: ['asha@example.com'],
        invalid: [],
      },
    );
  });

  it('reports what is not an address, as typed', () => {
    expect(parseAddressList('asha@example.com, Ben, cara@, Dan <dan at example.com>, <>')).toEqual({
      valid: ['asha@example.com'],
      invalid: ['Ben', 'cara@', 'dan at example.com', '<>'],
    });
  });

  it('finds nothing in empty text', () => {
    expect(parseAddressList(' \n ,; ')).toEqual({ valid: [], invalid: [] });
  });

  it('copes with a very long paste', () => {
    const text = Array.from({ length: 5_000 }, (_, i) => `p${String(i)}@example.com`).join('\n');
    expect(parseAddressList(text).valid).toHaveLength(5_000);
  });
});
