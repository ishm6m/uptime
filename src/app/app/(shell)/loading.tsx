export default function Loading() {
  return (
    <div className="page" aria-busy="true" aria-live="polite">
      <div className="skeleton" style={{ width: 220, height: 24 }} />
      <div className="skeleton" style={{ height: 84 }} />
      <div className="skeleton" style={{ height: 280 }} />
      <span className="sr-only">Loading</span>
    </div>
  );
}
