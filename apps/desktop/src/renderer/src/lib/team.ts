import { useEffect, useState } from 'react'
import { users as demoUsers, type User } from '@/data/mock'
import { useAuth } from '@/lib/auth'
import { supabase } from '@/lib/supabase'

/** Equipe da empresa: no app de demonstração vêm os exemplos; na versão web vêm do banco (tenant_members). */
/** Busca um usuário pelo id: equipe real na web, exemplos só no app de demonstração. */
export function useUserById(): (id?: string) => User | undefined {
  const team = useTeam()
  return (id) => team.find((u) => u.id === id)
}

export function useTeam(): User[] {
  const { session } = useAuth()
  const [members, setMembers] = useState<User[]>([])

  useEffect(() => {
    if (!supabase || !session) { setMembers([]); return }
    const client = supabase
    let alive = true
    const load = () => void client.schema('ic_chat').from('tenant_members').select('user_id, role, display_name').order('created_at')
      .then(({ data, error }) => {
        if (!alive || error) return
        setMembers((data ?? []).map((m) => ({
          id: String(m.user_id),
          name: String(m.display_name ?? 'Sem nome'),
          role: m.role === 'agent' ? 'analista' : 'gerente',
          presence: m.user_id === session.user.id ? 'online' : 'offline',
          activeChats: 0
        })))
      })
    load()
    window.addEventListener('icchat:team-refresh', load)
    const channel = client.channel(`team-${session.user.id}-${crypto.randomUUID()}`).on('postgres_changes',
      { event: '*', schema: 'ic_chat', table: 'tenant_members' }, load).subscribe()
    return () => { alive = false; window.removeEventListener('icchat:team-refresh', load); void client.removeChannel(channel) }
  }, [session])

  return supabase && session ? members : demoUsers
}
