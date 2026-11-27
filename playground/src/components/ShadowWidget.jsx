import { useEffect, useRef } from 'react'

// Content inside a shadow root, which the picker has to reach into.
export function ShadowWidget() {
  const ref = useRef(null)
  useEffect(() => {
    const el = ref.current
    if (el.shadowRoot) return
    el.attachShadow({ mode: 'open' }).innerHTML =
      '<style>p{margin:0;padding:12px;border:1px dashed #888}</style><p>Text inside a shadow root</p>'
  }, [])
  return <div ref={ref} />
}
