import { buttonVariants } from '@/components/ui/button'
import { cn } from '@/lib/utils'

export function GithubSignIn() {
  // GitHub refuses to render in iframes, so in the embedded dev preview the flow runs in its own tab.
  const embeddedPreview = process.env.NODE_ENV === 'development'

  return (
    <div className="flex flex-col gap-3">
      <a
        href="/auth/login?returnTo=/apps"
        className={cn(buttonVariants(), 'w-full')}
        {...(embeddedPreview ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
      >
        Continue with GitHub
      </a>
      {embeddedPreview && (
        <p className="text-pretty text-sm leading-relaxed text-muted-foreground">
          In the preview, sign-in opens in a new tab. Keep using the app in that tab.
        </p>
      )}
    </div>
  )
}
