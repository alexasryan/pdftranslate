create schema formatranslate;
revoke all on schema formatranslate from public,anon,authenticated;
create table formatranslate.usage (slot text primary key, bucket bigint not null, used int not null);
alter table formatranslate.usage enable row level security;
create function public.formatranslate_admit(client_hash text) returns boolean language plpgsql security definer set search_path='' as $$
declare t bigint := floor(extract(epoch from now()) / 60); n integer;
begin
 if client_hash !~ '^[0-9a-f]{64}$' or client_hash is null then return false; end if;
 insert into formatranslate.usage as u values ('daily',t/1440,1)
 on conflict (slot) do update set bucket=excluded.bucket,used=case when u.bucket=excluded.bucket then u.used+1 else 1 end returning used into n;
 if n>100 then return false; end if;
 delete from formatranslate.usage where slot<>'daily' and bucket<t-1;
 insert into formatranslate.usage as u values (client_hash,t,1)
 on conflict(slot) do update set bucket=t,used=case when u.bucket=t then u.used+1 else 1 end returning used into n;
 return n<=5;
end $$;
revoke execute on function public.formatranslate_admit(text) from public,anon,authenticated;
grant execute on function public.formatranslate_admit(text) to service_role;
