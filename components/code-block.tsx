export function CodeBlock({ code, label }: { code: string; label: string }) {
  return (
    <figure className="overflow-hidden rounded-lg border border-border">
      <figcaption className="border-b border-border bg-muted px-4 py-2 font-mono text-xs text-muted-foreground">
        {label}
      </figcaption>
      <pre className="overflow-x-auto bg-card p-4 font-mono text-sm leading-relaxed text-card-foreground">
        <code>{code}</code>
      </pre>
    </figure>
  )
}
