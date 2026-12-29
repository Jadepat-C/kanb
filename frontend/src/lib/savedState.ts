import { useCallback, useEffect, useRef, useState, type SetStateAction } from 'react'

/**
 * State that survives leaving the page and coming back, even after the browser is closed and opened again (localStorage, so it's kept per browser).
 * `key` should include the person's id so a shared browser never shows one person's filters to another; anything
 * saved that no longer fits (`valid` says no, or the JSON is damaged) is ignored.
 */
export function useSavedState<T>(key: string, initial: T, valid?: (v: unknown) => v is T): [T, (v: SetStateAction<T>) => void] {
  const read = (): T => {
    try {
      const raw = localStorage.getItem(key)
      if (raw !== null) {
        const v: unknown = JSON.parse(raw)
        if (!valid || valid(v)) return v as T
      }
    } catch {
      /* blocked storage or damaged JSON: start fresh */
    }
    return initial
  }
  const [value, setValue] = useState<T>(read)
  const first = useRef(true)
  useEffect(() => {
    if (first.current) {
      first.current = false
      return
    }
    try {
      localStorage.setItem(key, JSON.stringify(value))
    } catch {
      /* not kept: fine */
    }
  }, [key, value])
  const set = useCallback((v: SetStateAction<T>) => setValue(v), [])
  return [value, set]
}
