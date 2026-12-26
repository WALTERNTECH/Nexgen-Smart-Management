/** The app's own solid symbols, for the tabs at the bottom of a phone. */
const SHAPES = {
  home: 'M3 3h8v10H3zM13 3h8v6h-8zM13 11h8v10h-8zM3 15h8v6H3z',
  rent: 'M3 3h5v5H3zM9.5 3h5v5h-5zM16 3h5v5h-5zM3 9.5h5v5H3zM9.5 9.5h5v5h-5zM16 9.5h5v5h-5zM3 16h5v5H3zM9.5 16h5v5h-5zM16 16h5v5h-5z',
  people: 'M12 3a4.5 4.5 0 1 1 0 9 4.5 4.5 0 0 1 0-9zM3 21v-2.5C3 15.5 6.5 14 12 14s9 1.500 9 4.500V21z',
  money: 'M2 5h20v3.500H2zM2 11h20v8H2zM5 14v2h5v-2z',
  paper: 'M5 2h9l5 5v15H5zM8 11v2h8v-2zM8 15v2h8v-2z',
  more: 'M3 5h18v3H3zM3 10.500h18v3H3zM3 16h18v3H3z',
} as const
export type GlyphName = keyof typeof SHAPES
export const Glyph = ({ name, className }: { name: GlyphName; className?: string }) => <svg viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd" className={className} aria-hidden><path d={SHAPES[name]} /></svg>
