import { Badge } from '@/components/ui/badge'
import type { Permissions } from '@/lib/gh-proxy/config'

export function PermissionBadges({ permissions }: { permissions: Permissions }) {
  const entries = Object.entries(permissions).sort(([a], [b]) => a.localeCompare(b))
  return (
    <ul className="flex flex-wrap gap-1.5">
      {entries.map(([name, level]) => (
        <li key={name}>
          <Badge variant={level === 'read' ? 'secondary' : 'default'} className="font-mono">
            {name}:{level}
          </Badge>
        </li>
      ))}
    </ul>
  )
}
