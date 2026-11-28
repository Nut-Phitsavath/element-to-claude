import { ProductCard } from './components/ProductCard'
import { SignupForm } from './components/SignupForm'
import { ShadowWidget } from './components/ShadowWidget'

const checks = [
  'Click Element to Claude in the status bar. This page opens on port 7473.',
  'Hover: the box and label follow the element. Click a price: Claude gets ProductCard.jsx#8, App.jsx#39 (where the price is set) and index.css#12, and no file is added to the project.',
  'Click the Overlapping box: Claude gets App.jsx#56 and index.css#23. Alt+Shift+click it: index.css opens on the .over rule.',
  'Shift+click two product cards: both go in one go.',
  'Hover a price, press ↑ (or Alt+scroll up): the highlight grows to the whole card. ↓ goes back. Click picks the card.',
  'Alt+click "Add to cart", then Enter: ProductCard.jsx opens with the cursor on the <button> line, not the top.',
  'Alt+click a badge: a list offers Badge.jsx (the element), ProductCard.jsx (where <Badge> is used) and App.jsx (where tag="New" is set).',
  'Alt+click the Overlapping box: the cursor lands on that exact element in a long line of App.jsx.',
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
