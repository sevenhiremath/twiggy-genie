export default function HomePage() {
  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col justify-center px-6 py-16">
      <h1 className="text-3xl font-semibold tracking-tight text-stone-900">Twiggy Genie</h1>
      <p className="mt-3 text-base text-stone-600">
        Foundation API, database schema, authentication, and eval token endpoints are online.
      </p>
      <div className="mt-6 flex gap-4 text-sm font-medium text-orange-700">
        <a href="/api/health" className="underline underline-offset-4">
          /api/health
        </a>
      </div>
    </main>
  );
}
