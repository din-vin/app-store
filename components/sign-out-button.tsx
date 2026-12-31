export function SignOutButton() {
  return (
    <a href="/api/auth/logout" className="text-muted-foreground hover:text-foreground">
      Sign out
    </a>
  )
}
