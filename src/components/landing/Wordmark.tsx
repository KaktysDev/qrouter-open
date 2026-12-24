import Link from "next/link";

/** The same mark and name as the home page header. */
export default function Wordmark() {
  return (
    <Link href="/" className="qt-wordmark" aria-label="QRouter home">
      <svg viewBox="0 0 32 32" fill="none" aria-hidden="true"><rect width="32" height="32" rx="9" fill="#0d100e" /><path d="M-2 21.8H6.9A2.5 2.5 0 0 0 9.4 19.3V12.1A2.5 2.5 0 0 1 11.9 9.6H18.7A2.5 2.5 0 0 1 21.2 12.1V34" stroke="#42e59e" strokeWidth="3.4" /><circle cx="21.2" cy="21.8" r="2.3" fill="#42e59e" /><rect x=".5" y=".5" width="31" height="31" rx="8.5" stroke="#42e59e" strokeOpacity=".35" /></svg>
      QRouter
    </Link>
  );
}
