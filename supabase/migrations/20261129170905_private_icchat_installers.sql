insert into storage.buckets (id, name, public)
values ('icchat-installers', 'icchat-installers', false)
on conflict (id) do nothing;

create policy "IC Chat accounts read private installers"
on storage.objects
for select
to authenticated
using (
  bucket_id = 'icchat-installers'
  and coalesce((select auth.jwt()) ->> 'is_anonymous', 'false') = 'false'
  and (
    (select ic_chat.is_platform_admin())
    or exists (select 1 from ic_chat.tenant_members m where m.user_id = (select auth.uid()))
  )
);
