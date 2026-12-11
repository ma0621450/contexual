import { csvCell, csvRow } from './csv';

describe('usage csv safety', () => {
  it('prefixes formula characters and does not include message text', () => {
    expect(csvCell('=cmd')).toBe(`"'=cmd"`);
    expect(csvCell('+1')).toBe(`"'+1"`);
    expect(csvCell('-1')).toBe(`"'-1"`);
    expect(csvCell('@sum')).toBe(`"'@sum"`);
    const row = csvRow(['catalog_estimate', 'organization', 'safe']);
    expect(row).not.toContain('message');
    expect(row).toContain('catalog_estimate');
  });
});
