export default function Home() {
  return (
    <div style={{ fontFamily: 'Inter, system-ui, sans-serif', padding: '2rem', maxWidth: 560 }}>
      <h1 style={{ fontSize: '1.25rem', marginBottom: '0.5rem' }}>Job Assist API</h1>
      <p style={{ color: '#57534e', lineHeight: 1.5 }}>
        Local backend for the open-source Job Assist extension. Set <code>SERPER_API_KEY</code>{' '}
        in <code>.env.local</code>. Paste the API token from the server terminal into the extension
        Settings. License: Polyform Noncommercial 1.0.0 (see repo <code>LICENSE</code>).
      </p>
      <ul style={{ color: '#44403c', lineHeight: 1.6 }}>
        <li>
          <code>GET /api/company/diligence?name=…</code>
        </li>
        <li>
          <code>GET /api/company/search?q=…</code>
        </li>
        <li>
          <code>GET /api/data/layoffs/meta</code> — dataset age
        </li>
        <li>
          <code>POST /api/data/layoffs/refresh</code> — download latest Layoffs.fyi snapshot
        </li>
      </ul>
    </div>
  );
}