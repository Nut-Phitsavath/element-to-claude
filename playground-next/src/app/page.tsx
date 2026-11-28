import { ProductCard } from '@/components/ProductCard';
import { CartButton } from '@/components/CartButton';

// A Server Component page: ProductCard and Badge render on the server, CartButton on the client.
export default function Home() {
  return (
    <main className="page">
      <h1>Element to Claude: Next.js test page</h1>
      <div className="grid">
        <ProductCard name="Iced latte" price="$3.50" tag="New" />
        <ProductCard name="Matcha" price="$4.00" />
      </div>
      <CartButton label="Checkout" />
      <div className="over">Overlapping</div>
    </main>
  );
}
