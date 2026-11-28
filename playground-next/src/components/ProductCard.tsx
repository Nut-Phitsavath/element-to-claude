import { Badge } from './Badge';

export function ProductCard({ name, price, tag }: { name: string; price: string; tag?: string }) {
  return (
    <article className="card">
      <h3>{name}</h3>
      <p className="price">{price}</p>
      {tag && <Badge>{tag}</Badge>}
    </article>
  );
}
