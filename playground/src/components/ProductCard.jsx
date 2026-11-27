import { Badge } from './Badge'

export function ProductCard({ name, price, tag }) {
  return (
    <article className="card">
      <div className="thumb" aria-hidden="true" />
      <h3>{name}</h3>
      <p className="price">{price}</p>
      {tag && <Badge>{tag}</Badge>}
      <button type="button">Add to cart</button>
    </article>
  )
}
