# modal run: many node commands at once, each on its own small machine. usage: python run.py <outdir> < commands (one per line: name<TAB>command)
import modal, sys, os, time
R=os.environ.get('YOMERU_BENCH', os.path.expanduser('~/Documents/yomeru-bench'))  # folder with engine/, tools/, data/build/words.json
image=(modal.Image.debian_slim().apt_install('curl','xz-utils')
  .run_commands('curl -fsSL https://nodejs.org/dist/v24.3.0/node-v24.3.0-linux-x64.tar.xz | tar -xJ -C /usr/local --strip-components=1')
  .add_local_dir(R,'/app',ignore=['.git','out','**/.cache']))
app=modal.App('yomeru-bench',image=image)
@app.function(cpu=8,memory=6144,timeout=1800,max_containers=20)
def run(cmd):
    import subprocess,time
    t=time.time(); p=subprocess.run(cmd,shell=True,cwd='/app',capture_output=True,text=True)
    return p.stdout+p.stderr, p.returncode, time.time()-t
if __name__=='__main__':
    out=sys.argv[1]; os.makedirs(out,exist_ok=True)
    jobs=[l.rstrip('\n').split('\t') for l in sys.stdin if l.strip()]
    t=time.time(); sec=0
    with app.run():
        for (n,_),r in zip(jobs,run.map([c for _,c in jobs],return_exceptions=True)):
            if isinstance(r,Exception): print(n,'FAILED',str(r)[:200]); continue
            open(f'{out}/{n}.txt','w').write(r[0]); sec+=r[2]
            if r[1]: print(n,'exit',r[1],r[0][-200:])
    print(f'{len(jobs)} jobs, {time.time()-t:.0f} s wall, {sec:.0f} s of 8 cores, about ${sec*8*0.0000131+sec*6*0.00000222:.2f}')
