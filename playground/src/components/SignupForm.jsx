import { useState } from 'react'

export function SignupForm() {
  const [sent, setSent] = useState(false)
  return (
    <form className="form" onSubmit={(e) => { e.preventDefault(); setSent(true) }}>
      <label>Email <input type="email" placeholder="you@example.com" /></label>
      <label>Plan
        <select defaultValue="free"><option value="free">Free</option><option value="pro">Pro</option></select>
      </label>
      <button type="submit">Sign up</button>
      {sent && <p role="status">Sent. Picking still works after a state change.</p>}
    </form>
  )
}
