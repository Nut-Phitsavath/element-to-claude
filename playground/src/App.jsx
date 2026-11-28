import { ProductCard } from './components/ProductCard'
import { SignupForm } from './components/SignupForm'
import { ShadowWidget } from './components/ShadowWidget'

const checks = [
  'Click Element to Claude in the status bar. This page opens on port 7473.',
  'Hover: the box and label follow the element. Click a price: Claude gets the price line in ProductCard.jsx, the line in App.jsx where the price is set, and the .price rule in index.css. No file is added to the project.',
  'Click the Overlapping box: Claude gets its line in App.jsx and the .over rule in index.css. Alt+Shift+click it: index.css opens on the .over rule.',
  'Shift+click two product cards: both go in one go.',
  'Hover a price, press ↑ (or Alt+scroll up): the highlight grows to the whole card. ↓ goes back. Click picks the card.',
  'Alt+click "Add to cart", then Enter: ProductCard.jsx opens with Add to cart selected. Type a new label and save.',
  'Alt+click a badge: one list with "New" (App.jsx, where tag="New" is set), each .badge value (background, color…) and the code. Pick background: its value is selected in index.css.',
  'Alt+click the card frame (not its text): a list offers ProductCard.jsx, App.jsx and the .card rule in index.css.',
  'Esc stops picking. Alt+Shift+X (click in the page first) starts again.',
  'Pick inside the iframe, the shadow box and the scroll box.',
  'Submit the form, then pick again: picking survives a re-render.',
]

export default function App() {
  return (
    <>
      <header className="header">
        <strong>Element to Claude: test page</strong>
        <nav>
          <a href="#cards">Cards</a>
          <a href="#tricky">Tricky cases</a>
          {/* Hardcoded to the dev port: following it leaves the picker address. */}
          <a href="http://localhost:5173/">Hardcoded localhost link</a>
        </nav>
      </header>

      <main>
        <section>
          <h2>What to try</h2>
          <ol className="checks">{checks.map((c) => <li key={c}><label><input type="checkbox" /> {c}</label></li>)}</ol>
        </section>

        <section id="cards">
          <h2>Same component many times</h2>
          <div className="grid">
            <ProductCard name="Iced latte" price="$3.50" tag="New" />
            <ProductCard name="Croissant" price="$2.20" />
            <ProductCard name="Matcha" price="$4.00" tag="Popular" />
          </div>
        </section>

        <section>
          <h2>Form</h2>
          <SignupForm />
        </section>

        <section id="tricky">
          <h2>Tricky cases</h2>
          <div className="tricky">
            <ShadowWidget />
            <iframe src="/frame.html" title="Same-origin frame" />
            <div className="scroller">{Array.from({ length: 30 }, (_, i) => <p key={i}>Row {i + 1} in a scroll box</p>)}</div>
            <div className="stack"><div className="under">Under</div><div className="over">Overlapping</div></div>
            <svg width="48" height="48" viewBox="0 0 24 24" role="img" aria-label="SVG icon"><circle cx="12" cy="12" r="10" fill="#1a73e8" /></svg>
            <p className="tiny">Very small text</p>
          </div>
        </section>
      </main>
      <footer className="footer">Fixed footer: the Pick button must not hide it completely.</footer>
    </>
  )
}
