/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        ink: {
          950: '#0B0D10', 900: '#111418', 800: '#1B1F25', 700: '#2A2F37', 600: '#4B5563',
          500: '#5B636E', 400: '#9CA3AF', 300: '#D4D4CF', 200: '#E4E4E0', 100: '#EFEFEB', 50: '#F7F7F4',
        },
        paper: '#F4F4F1',
        gold: { 50: '#FAF5E6', 100: '#F1E6C4', 300: '#E3B62F', 400: '#C9A227', 500: '#B08A22', 600: '#A07A1F', 700: '#7D5F18' },
        ok: { 50: '#E9F4EC', 600: '#1E7A3F', 700: '#166534' },
        warn: { 50: '#FDF3DC', 600: '#A86A00', 700: '#8A5A00' },
        bad: { 50: '#FBEAEA', 600: '#B42318', 700: '#9B1C1C' },
      },
      fontFamily: {
        sans: ['Archivo Variable', 'ui-sans-serif', 'system-ui', '-apple-system', 'Segoe UI', 'Roboto', 'Helvetica Neue', 'Arial', 'sans-serif'],
      },
      boxShadow: {
        card: '0 1px 2px rgba(17,20,24,.04)',
        pop: '0 12px 40px -12px rgba(17,20,24,.28)',
        btn: 'inset 0 1px 0 rgba(255,255,255,.12), 0 1px 2px rgba(17,20,24,.25)',
      },
      screens: { xs: '400px' },
    },
  },
  plugins: [],
}
