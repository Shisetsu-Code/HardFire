import sys,json,os,fcntl,datetime
q=json.load(sys.stdin)
try:
 with open(q['lease']+'.lock','a') as lock:
  try: fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
  except BlockingIOError: raise RuntimeError('ALREADY_OWNED')
  if os.path.exists(q['lease']):
   with open(q['lease']) as f: owner=json.load(f)
   pid=owner.get('pid')
   if not isinstance(pid,int) or pid<=0: raise RuntimeError('ALREADY_OWNED')
   try: os.kill(pid,0)
   except ProcessLookupError: pass
   else: raise RuntimeError('ALREADY_OWNED')
   os.unlink(q['lease'])
  with open(q['lease'],'x') as f:
   json.dump(dict(pid=q['pid'],token=q['token'],createdAt=datetime.datetime.now(datetime.timezone.utc).isoformat()),f)
   f.flush();os.fsync(f.fileno())
 print(json.dumps(dict(ok=True)))
except Exception as e: print(json.dumps(dict(ok=False,error=str(e))))
