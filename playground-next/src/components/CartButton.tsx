'use client';

import { useState } from 'react';

export function CartButton({ label }: { label: string }) {
  const [count, setCount] = useState(0);
  return (
    <button type="button" className="cart" onClick={() => setCount(count + 1)}>
      {label} ({count})
    </button>
  );
}
