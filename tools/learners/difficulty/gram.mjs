import * as M from './model.mjs';
// per series: G (p x p) and h, the second-order picture of the log likelihood around eta, date curve eliminated
export function gram(s,x,p,eta){const {N}=s,m=s.M,t2=1/(M.O.tau**2),d=new Float64Array(m),e=new Float64Array(m),A=new Float64Array(m*p),G=new Float64Array(p*p),h=new Float64Array(p);
 for(let i=0;i<N;i++){const P=M.sig(eta[i]),w=Math.max(1e-6,P*(1-P)),r=s.Y[i]-P,k=s.k[i],f=s.f[i],g=1-f,b=i*p;d[k]+=w*g*g;d[k+1]+=w*f*f;e[k]+=w*g*f;for(let j=0;j<p;j++){const v=x[b+j];if(v===0)continue;h[j]+=r*v;const wv=w*v;A[k*p+j]+=wv*g;A[(k+1)*p+j]+=wv*f;for(let l=0;l<=j;l++)G[j*p+l]+=wv*x[b+l];}}
 d[0]+=1/9;for(let k=0;k<m-1;k++){d[k]+=t2;d[k+1]+=t2;e[k]-=t2;}const B=Float64Array.from(A);
 for(let k=1;k<m;k++){const q=e[k-1]/d[k-1];d[k]-=q*e[k-1];for(let c=0;c<p;c++)B[k*p+c]-=q*B[(k-1)*p+c];}for(let c=0;c<p;c++)B[(m-1)*p+c]/=d[m-1];for(let k=m-2;k>=0;k--)for(let c=0;c<p;c++)B[k*p+c]=(B[k*p+c]-e[k]*B[(k+1)*p+c])/d[k];
 for(let k=0;k<m;k++)for(let j=0;j<p;j++){const v=A[k*p+j];if(v)for(let l=0;l<=j;l++)G[j*p+l]-=v*B[k*p+l];}for(let j=0;j<p;j++)for(let l=0;l<j;l++)G[l*p+j]=G[j*p+l];return {G,h};}
export function sub(G,p,ix){const q=ix.length,o=new Float64Array(q*q);for(let a=0;a<q;a++)for(let b=0;b<q;b++)o[a*q+b]=G[ix[a]*p+ix[b]];return o;}
