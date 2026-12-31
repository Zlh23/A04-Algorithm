struct Eval{double objective,crossings,contacts,overlaps,bends,length,width,height,area,compactness,directionPenalty;int flags,diffOk;};
__device__ float mn(float a,float b){return a<b?a:b;} __device__ float mx(float a,float b){return a>b?a:b;} __device__ bool eq(float a,float b){return fabsf(a-b)<.01f;}
__device__ bool boxHit(float ax,float ay,float aw,float ah,float bx,float by,float bw,float bh){return ax<bx+bw-.001f&&ax+aw>bx+.001f&&ay<by+bh-.001f&&ay+ah>by+.001f;}
__device__ bool crossSeg(float ax,float ay,float bx,float by,float cx,float cy,float dx,float dy,float* x,float* y){bool ah=eq(ay,by),bh=eq(cy,dy);if(ah==bh)return false;float lx=ah?mn(ax,bx):mn(cx,dx),rx=ah?mx(ax,bx):mx(cx,dx),ty=ah?mn(cy,dy):mn(ay,by),byy=ah?mx(cy,dy):mx(ay,by),xx=ah?cx:ax,yy=ah?ay:cy;if(xx<lx-.01f||xx>rx+.01f||yy<ty-.01f||yy>byy+.01f)return false;*x=xx;*y=yy;return true;}
__device__ bool endpoint(float x,float y,int r,const float* p,const int* st,const int* n){int s=st[r],c=n[r];return c>0&&((eq(x,p[2*s])&&eq(y,p[2*s+1]))||(eq(x,p[2*(s+c-1)])&&eq(y,p[2*(s+c-1)+1])));}
__device__ float gap(float a,float b,float c,float d){return mx(0.f,mx(mn(a,b)-mx(c,d),mn(c,d)-mx(a,b)));}
__device__ bool meetSingle(float ax,float ay,float bx,float by,float cx,float cy,float dx,float dy){float ix=0,iy=0;if(crossSeg(ax,ay,bx,by,cx,cy,dx,dy,&ix,&iy))return true;bool ah=eq(ay,by),bh=eq(cy,dy);if(ah!=bh)return false;if(ah&&!eq(ay,cy))return false;if(!ah&&!eq(ax,cx))return false;float a0=ah?mn(ax,bx):mn(ay,by),a1=ah?mx(ax,bx):mx(ay,by),b0=ah?mn(cx,dx):mn(cy,dy),b1=ah?mx(cx,dx):mx(cy,dy);return fabsf(mn(a1,b1)-mx(a0,b0))<=.01f;}
__device__ bool hitsRect(float x1,float y1,float x2,float y2,float rx,float ry,float rw,float rh,float pad){float l=rx-pad,r=rx+rw+pad,t=ry-pad,b=ry+rh+pad;if(eq(y1,y2))return y1>t+.01f&&y1<b-.01f&&mx(mn(x1,x2),l+.01f)<mn(mx(x1,x2),r-.01f);return x1>l+.01f&&x1<r-.01f&&mx(mn(y1,y2),t+.01f)<mn(mx(y1,y2),b-.01f);}
extern "C" __global__ void propagateConstraints(const float* domains,const int* offsets,const int* counts,const int* cf,const int* ct,const float* cm,int nv,int nc,int* feasible,float* loOut,float* hiOut,int* allowedCount,unsigned long long* expanded){
 if(blockIdx.x||threadIdx.x)return;const float neg=-1.e25f;float d[64*64],lo[64],hi[64];bool ok=true;
 for(int i=0;i<nv;i++){lo[i]=1.e25f;hi[i]=-1.e25f;for(int j=0;j<counts[i];j++){float x=domains[offsets[i]+j];lo[i]=fminf(lo[i],x);hi[i]=fmaxf(hi[i],x);}loOut[i]=lo[i];hiOut[i]=hi[i];for(int j=0;j<nv;j++)d[i*nv+j]=i==j?0.f:neg;}
 for(int k=0;k<nc;k++){int a=cf[k],b=ct[k];if(cm[k]>d[a*nv+b])d[a*nv+b]=cm[k];}
 for(int k=0;k<nv;k++)for(int i=0;i<nv;i++)if(d[i*nv+k]>neg/2)for(int j=0;j<nv;j++)if(d[k*nv+j]>neg/2)d[i*nv+j]=fmaxf(d[i*nv+j],d[i*nv+k]+d[k*nv+j]);
 for(int i=0;i<nv;i++)if(d[i*nv+i]>.001f)ok=false;
 for(int it=0;it<nv&&ok;it++){bool changed=false;for(int k=0;k<nc;k++){int a=cf[k],b=ct[k];float nl=fmaxf(lo[b],lo[a]+cm[k]),nh=fminf(hi[a],hi[b]-cm[k]);if(nl>lo[b]+.001f){lo[b]=nl;changed=true;}if(nh<hi[a]-.001f){hi[a]=nh;changed=true;}if(lo[a]>hi[a]+.001f||lo[b]>hi[b]+.001f)ok=false;}if(!changed)break;}
 unsigned long long product=1;
 for(int i=0;i<nv;i++){int kept=0;for(int j=0;j<counts[i];j++){float x=domains[offsets[i]+j];if(x>=lo[i]-.001f&&x<=hi[i]+.001f)kept++;}allowedCount[i]=kept;if(lo[i]<=hi[i]){loOut[i]=lo[i];hiOut[i]=hi[i];}if(!kept)ok=false;if(product>0&&kept)product*=kept;else product=0;}
 feasible[0]=ok?1:0;expanded[0]=ok?product:0;
}
extern "C" __global__ void makeCandidates(const float* bn,const float* bp,const float* bt,const float* dv,const int* doff,const int* dcount,const int* allowedCount,const unsigned long long* expanded,const int* tgt,const int* owner,const int* field,const int* bindVar,int bindCount,const int* portNode,const int* cf,const int* ct,const float* cm,const int* topologyOK,const float* intervalLo,const float* intervalHi,int nc,int nn,int np,int nt,int nv,int ncan,float* nodes,float* ports,float* points,float* values,int* diffOK){
 int c=blockIdx.x*blockDim.x+threadIdx.x;if(c>=ncan)return;if(!topologyOK[0]||((unsigned long long)c)>=expanded[0]){diffOK[c]=2;return;}int rem=c;float v[64];
 for(int i=0;i<nv;i++){int n=allowedCount[i],q=n?rem%n:0;rem=n?rem/n:0;float x=0;int seen=0;for(int j=0;j<dcount[i];j++){float z=dv[doff[i]+j];if(z>=intervalLo[i]-.001f&&z<=intervalHi[i]+.001f){if(seen==q){x=z;break;}seen++;}}v[i]=x;values[c*64+i]=v[i];}
 bool ok=true;for(int i=0;i<nc;i++)if(v[ct[i]]-v[cf[i]]+.001f<cm[i])ok=false;if(!ok){diffOK[c]=0;return;}diffOK[c]=1;
 float* n=nodes+c*nn*2;float* p=ports+c*np*2;float* t=points+c*nt*2;for(int i=0;i<nn*2;i++)n[i]=bn[i];for(int i=0;i<np*2;i++)p[i]=bp[i];for(int i=0;i<nt*2;i++)t[i]=bt[i];
 for(int b=0;b<bindCount;b++)if(tgt[b]==0&&owner[b]<nn&&field[b]<2){int vi=bindVar[b],o=owner[b],f=field[b];float d=v[vi]-n[2*o+f];n[2*o+f]=v[vi];for(int q=0;q<np;q++)if(portNode[q]==o)p[2*q+f]+=d;}
 for(int b=0;b<bindCount;b++)if(tgt[b]==1&&owner[b]<np&&field[b]<2)p[2*owner[b]+field[b]]=v[bindVar[b]];
 for(int q=0;q<np;q++){float ox=bp[2*q],oy=bp[2*q+1],x=p[2*q],y=p[2*q+1];if(!eq(ox,x)||!eq(oy,y))for(int j=0;j<nt;j++)if(eq(bt[2*j],ox)&&eq(bt[2*j+1],oy)){t[2*j]=x;t[2*j+1]=y;}}
 for(int b=0;b<bindCount;b++){int vi=bindVar[b];if(tgt[b]==2&&owner[b]<nt&&field[b]<2)t[2*owner[b]+field[b]]=v[vi];}
}
extern "C" __global__ void makeCutCandidates(const float* bn,const float* bp,const float* bt,const float* bg,const float* bl,const float* cut,const float* delta,const int* axis,const int* portNode,int nn,int np,int nt,int ng,int nl,int ncan,float* nodes,float* ports,float* points,float* groups,float* labels){
 int c=blockIdx.x*blockDim.x+threadIdx.x;if(c>=ncan)return;float at=cut[c],shift=delta[c];int ax=axis[c];float* n=nodes+c*nn*2;float* p=ports+c*np*2;float* t=points+c*nt*2;float* g=groups+c*ng*4;float* l=labels+c*nl*4;
 for(int i=0;i<nn*2;i++)n[i]=bn[i];for(int i=0;i<np*2;i++)p[i]=bp[i];for(int i=0;i<nt*2;i++)t[i]=bt[i];for(int i=0;i<ng*4;i++)g[i]=bg[i];for(int i=0;i<nl*4;i++)l[i]=bl[i];
 for(int i=0;i<nn;i++){int k=2*i+ax;if(n[k]>=at)n[k]-=shift;}for(int i=0;i<np;i++){int k=2*i+ax,owner=portNode[i];if(owner>=0&&bn[2*owner+ax]>=at)p[k]-=shift;}
 for(int i=0;i<nt;i++){int k=2*i+ax;bool anchored=false;for(int q=0;q<np;q++)if(eq(bt[k],bp[2*q+ax])&&eq(bt[k+1-ax],bp[2*q+1-ax])){int owner=portNode[q];if(owner>=0&&bn[2*owner+ax]>=at){t[k]-=shift;anchored=true;break;}}if(!anchored&&bt[k]>=at)t[k]-=shift;}
 int sz=2+ax;for(int i=0;i<ng;i++){float start=g[4*i+ax],end=start+g[4*i+sz];if(start>=at)g[4*i+ax]-=shift;else if(end>=at)g[4*i+sz]=fmaxf(1.f,g[4*i+sz]-shift);}for(int i=0;i<nl;i++){float start=l[4*i+ax],end=start+l[4*i+sz];if(start>=at)l[4*i+ax]-=shift;else if(end>=at)l[4*i+sz]=fmaxf(1.f,l[4*i+sz]-shift);}
}
extern "C" __global__ void makeDetourCandidates(const float* bn,const float* bp,const float* bt,const int* baseSecStart,const int* baseSecLen,const int* secRoute,const int* secRole,const int* baseRouteStart,const int* baseRouteLen,const int* descriptorSec,const int* descriptorPoint,const int* descriptorAxis,const int* descriptorSign,const float* descriptorOffset,int nn,int np,int nt,int ns,int nr,int ncan,float* nodes,float* ports,float* points,int* candSecStart,int* candSecLen,int* candRouteStart,int* candRouteLen){
 int c=blockIdx.x*blockDim.x+threadIdx.x;if(c>=ncan)return;int s=descriptorSec[c],pt=descriptorPoint[c],ax=descriptorAxis[c],sg=descriptorSign[c];float off=descriptorOffset[c];float* n=nodes+c*nn*2;float* p=ports+c*np*2;float* t=points+c*(nt+2);for(int i=0;i<nn*2;i++)n[i]=bn[i];for(int i=0;i<np*2;i++)p[i]=bp[i];
 int ins=baseSecStart[s]+pt;for(int j=0;j<nt;j++){int dst=j>ins?j+2:j;t[2*dst]=bt[2*j];t[2*dst+1]=bt[2*j+1];}float x1=bt[2*ins],y1=bt[2*ins+1],x2=bt[2*(ins+1)],y2=bt[2*(ins+1)+1];if(ax==0){t[2*(ins+1)]=x1;t[2*(ins+1)+1]=y1+sg*off;t[2*(ins+2)]=x2;t[2*(ins+2)+1]=y2+sg*off;}else{t[2*(ins+1)]=x1+sg*off;t[2*(ins+1)+1]=y1;t[2*(ins+2)]=x2+sg*off;t[2*(ins+2)+1]=y2;}
 for(int i=0;i<ns;i++){candSecStart[c*ns+i]=baseSecStart[i]+(i>s?2:0);candSecLen[c*ns+i]=baseSecLen[i]+(i==s?2:0);}for(int i=0;i<nr;i++){candRouteStart[c*nr+i]=baseRouteStart[i];candRouteLen[c*nr+i]=baseRouteLen[i];}if(secRole[s]==0)candRouteLen[c*nr+secRoute[s]]+=2;
}
extern "C" __global__ void scoreCandidates(const float* nodes,const float* dims,const int* nodeGroup,const float* ports,const int* side,const int* outputPort,const int* portNode,const float* points,const int* secRoute,const int* secRole,const int* baseSecStart,const int* baseSecLen,const int* secTarget,int ns,const int* routeSrc,const int* routeDst,const int* baseRouteStart,const int* baseRouteLen,const int* routeFirst,const int* routeNS,const int* bidir,int nr,const float* groups,const float* cutGroups,const int* groupLinkCount,const int* groupLinks,int ng,const float* labels,const float* cutLabels,int nl,const int* diffOK,int useCut,int useDetour,const int* candSecStart,const int* candSecLen,const int* candRouteStart,const int* candRouteLen,int nn,int np,int nt,float spacing,float tw,float th,int ncan,Eval* out){
 int c=blockIdx.x*blockDim.x+threadIdx.x;if(c>=ncan)return;Eval e{};e.diffOk=diffOK[c];if(e.diffOk!=1){if(e.diffOk==0)e.flags|=512;else e.flags|=1024;out[c]=e;return;}const int* secStart=useDetour?candSecStart+c*ns:baseSecStart;const int* secLen=useDetour?candSecLen+c*ns:baseSecLen;const int* routeStart=useDetour?candRouteStart+c*nr:baseRouteStart;const int* routeLen=useDetour?candRouteLen+c*nr:baseRouteLen;const float* n=nodes+c*nn*2;const float* p=ports+c*np*2;const float* t=points+c*nt*2;const float* grp=useCut?cutGroups+c*ng*4:groups;const float* lb=useCut?cutLabels+c*nl*4:labels;
 float l=1e30f,r=-1e30f,top=1e30f,bottom=-1e30f;for(int i=0;i<nn;i++){float x=n[2*i],y=n[2*i+1],w=dims[2*i],h=dims[2*i+1];l=mn(l,x-w/2);r=mx(r,x+w/2);top=mn(top,y-h/2);bottom=mx(bottom,y+h/2);}for(int i=0;i<ng;i++){l=mn(l,grp[4*i]);r=mx(r,grp[4*i]+grp[4*i+2]);top=mn(top,grp[4*i+1]);bottom=mx(bottom,grp[4*i+1]+grp[4*i+3]);}for(int i=0;i<nt;i++){l=mn(l,t[2*i]);r=mx(r,t[2*i]);top=mn(top,t[2*i+1]);bottom=mx(bottom,t[2*i+1]);}
 e.width=r-l+2*spacing;e.height=bottom-top+2*spacing;e.area=e.width*e.height;e.compactness=fmax(1.0,fmax(e.width/(double)tw,e.height/(double)th))-1.0+.8*e.area/((double)tw*(double)th)+.08*e.height/(double)th;
 bool pair=true;float g=2*spacing;for(int a=0;a<nn;a++)for(int b=a+1;b<nn;b++)if(boxHit(n[2*a]-dims[2*a]/2-g,n[2*a+1]-dims[2*a+1]/2-g,dims[2*a]+2*g,dims[2*a+1]+2*g,n[2*b]-dims[2*b]/2,n[2*b+1]-dims[2*b+1]/2,dims[2*b],dims[2*b+1]))pair=false;if(!pair)e.flags|=1;
 bool labs=true;for(int a=0;a<nl;a++)for(int b=a+1;b<nl;b++)if(boxHit(lb[4*a],lb[4*a+1],lb[4*a+2],lb[4*a+3],lb[4*b],lb[4*b+1],lb[4*b+2],lb[4*b+3]))labs=false;if(!labs)e.flags|=4;
 bool sides=true;for(int a=0;a<np;a++)if(outputPort[a]&&side[a]!=1&&side[a]!=2)sides=false;if(!sides)e.flags|=8;
 bool ortho=true;for(int s=0;s<ns;s++)for(int i=1;i<secLen[s];i++){int q=secStart[s]+i;if(!eq(t[2*q-2],t[2*q])&&!eq(t[2*q-1],t[2*q+1]))ortho=false;}if(!ortho)e.flags|=16;
 bool endpoints=true;
 for(int q=0;q<nr;q++){
  int f=routeFirst[q],count=routeNS[q],tr=-1;
  for(int j=0;j<count;j++)if(secRole[f+j]==0){tr=f+j;break;}
  if(tr<0){endpoints=false;continue;}
  int st=secStart[tr],len=secLen[tr],sp=routeSrc[q];
  if(len<1||!eq(t[2*st],p[2*sp])||!eq(t[2*st+1],p[2*sp+1]))endpoints=false;
  int branches=0;
  for(int j=0;j<count;j++){int z=f+j;if(secRole[z]!=1)continue;branches++;int target=secTarget[z],bs=secStart[z],bl=secLen[z];
   if(target<0||bl<1||!eq(t[2*(bs+bl-1)],p[2*target])||!eq(t[2*(bs+bl-1)+1],p[2*target+1])||!eq(t[2*bs],t[2*(st+len-1)])||!eq(t[2*bs+1],t[2*(st+len-1)+1]))endpoints=false;
  }
  if(!branches){int target=routeDst[q];if(target<0||len<1||!eq(t[2*(st+len-1)],p[2*target])||!eq(t[2*(st+len-1)+1],p[2*target+1]))endpoints=false;}
 }
 if(!endpoints)e.flags|=32;
 bool groupClean=true,external=true;
 for(int gi=0;gi<ng;gi++){
  float gx=groups[4*gi],gy=groups[4*gi+1],gw=groups[4*gi+2],gh=groups[4*gi+3];
  for(int q=0;q<nn;q++)if(nodeGroup[q]!=gi&&boxHit(n[2*q]-dims[2*q]/2,n[2*q+1]-dims[2*q+1]/2,dims[2*q],dims[2*q+1],gx-spacing,gy-spacing,gw+2*spacing,gh+2*spacing))external=false;
  for(int q=0;q<nr;q++){
   bool linked=false;for(int k=0;k<groupLinkCount[gi];k++)if(groupLinks[gi*nr+k]==q)linked=true;
   int sn=portNode[routeSrc[q]],tn=routeDst[q]>=0?portNode[routeDst[q]]:-1;bool internal=linked&&sn>=0&&tn>=0&&nodeGroup[sn]==gi&&nodeGroup[tn]==gi;
   for(int k=0;k<routeNS[q];k++){int sec=routeFirst[q]+k,st=secStart[sec],len=secLen[sec];
    for(int j=0;j<len;j++){
     float x=t[2*(st+j)],y=t[2*(st+j)+1];
     if(internal&&(x<=gx+.01f||x>=gx+gw-.01f||y<=gy+.01f||y>=gy+gh-.01f))groupClean=false;
     if(!linked&&j>0){float x1=t[2*(st+j-1)],y1=t[2*(st+j-1)+1],x2=x,y2=y;float gl=gx-spacing,gr=gx+gw+spacing,gt=gy-spacing,gb=gy+gh+spacing;
      bool touches1=x1>gl+.01f&&x1<gr-.01f&&y1>gt+.01f&&y1<gb-.01f;
      bool touches2=x2>gl+.01f&&x2<gr-.01f&&y2>gt+.01f&&y2<gb-.01f;
      if(touches1||touches2||hitsRect(x1,y1,x2,y2,gx,gy,gw,gh,spacing))groupClean=false;
     }
     if(linked&&!internal&&j>0){float x1=t[2*(st+j-1)],y1=t[2*(st+j-1)+1],x2=x,y2=y;bool horizontal=eq(y1,y2),vertical=eq(x1,x2);
      bool ox=mx(mn(x1,x2),gx-spacing)<mn(mx(x1,x2),gx+gw+spacing)-.01f;
      bool oy=mx(mn(y1,y2),gy-spacing)<mn(mx(y1,y2),gy+gh+spacing)-.01f;
      if(horizontal&&ox&&(fabsf(y1-gy)<spacing-1e-6f||fabsf(y1-(gy+gh))<spacing-1e-6f))groupClean=false;
      if(vertical&&oy&&(fabsf(x1-gx)<spacing-1e-6f||fabsf(x1-(gx+gw))<spacing-1e-6f))groupClean=false;
     }
    }
   }
  }
 }
 if(!groupClean)e.flags|=64;if(!external)e.flags|=256;
 bool lane=true,nodeRoute=true;
 for(int a=0;a<nr;a++)for(int b=a+1;b<nr;b++){
  for(int ia=0;ia<routeNS[a];ia++){int sa=routeFirst[a]+ia,sta=secStart[sa],na=secLen[sa];
   for(int ib=0;ib<routeNS[b];ib++){int sb=routeFirst[b]+ib,stb=secStart[sb],nb=secLen[sb];
    for(int i=1;i<na;i++)for(int j=1;j<nb;j++){
     float x1=t[2*(sta+i-1)],y1=t[2*(sta+i-1)+1],x2=t[2*(sta+i)],y2=t[2*(sta+i)+1];
     float z1=t[2*(stb+j-1)],w1=t[2*(stb+j-1)+1],z2=t[2*(stb+j)],w2=t[2*(stb+j)+1],ix=0,iy=0;
     bool inter=crossSeg(x1,y1,x2,y2,z1,w1,z2,w2,&ix,&iy);
     bool ae=inter&&endpoint(ix,iy,a,t,routeStart,routeLen),be=inter&&endpoint(ix,iy,b,t,routeStart,routeLen);
     if(inter){bool dup=false;
      for(int ii=1;ii<=i&&!dup;ii++){int stop=ii==i?j:nb;for(int jj=1;jj<stop&&!dup;jj++){float qx=0,qy=0;
       if(crossSeg(t[2*(sta+ii-1)],t[2*(sta+ii-1)+1],t[2*(sta+ii)],t[2*(sta+ii)+1],t[2*(stb+jj-1)],t[2*(stb+jj-1)+1],t[2*(stb+jj)],t[2*(stb+jj)+1],&qx,&qy)&&eq(qx,ix)&&eq(qy,iy))dup=true;
      }}
      if(!dup){e.contacts++;if(!(ae&&be))e.crossings++;}
     }
     bool ah=eq(y1,y2),bh=eq(w1,w2);
     if(ah==bh&&((ah&&eq(y1,w1))||(!ah&&eq(x1,z1)))){float ov=ah?mn(mx(x1,x2),mx(z1,z2))-mx(mn(x1,x2),mn(z1,z2)):mn(mx(y1,y2),mx(w1,w2))-mx(mn(y1,y2),mn(w1,w2));if(ov>.01f)e.overlaps++;}
     float dx=gap(x1,x2,z1,z2),dy=gap(y1,y2,w1,w2),al=hypotf(x2-x1,y2-y1),bl=hypotf(z2-z1,w2-w1);
     if(al>=.01f&&bl>=.01f&&!meetSingle(x1,y1,x2,y2,z1,w1,z2,w2)&&hypotf(dx,dy)+.001f<spacing)lane=false;
    }
   }
  }
 }
 if(!lane)e.flags|=2;
 for(int s=0;s<ns;s++){int q=secRoute[s],st=secStart[s],len=secLen[s],target=secTarget[s],sp=routeSrc[q],sn=portNode[sp],tn=target>=0?portNode[target]:-1;
  for(int i=1;i<len;i++)for(int nd=0;nd<nn;nd++){if((i==1&&secRole[s]==0&&nd==sn)||(i==len-1&&nd==tn))continue;if(hitsRect(t[2*(st+i-1)],t[2*(st+i-1)+1],t[2*(st+i)],t[2*(st+i)+1],n[2*nd]-dims[2*nd]/2,n[2*nd+1]-dims[2*nd+1]/2,dims[2*nd],dims[2*nd+1],spacing))nodeRoute=false;}
 }
 if(!nodeRoute)e.flags|=128;
 for(int q=0;q<nr;q++){int f=routeFirst[q],count=routeNS[q],tr=-1,branches=0;for(int k=0;k<count;k++){int s=f+k;if(secRole[s]==0)tr=s;else if(secRole[s]==1)branches++;}if(tr<0)continue;int st=secStart[tr],len=secLen[tr];
  if(!branches){for(int i=1;i<len;i++)e.length+=fabsf(t[2*(st+i)]-t[2*(st+i-1)])+fabsf(t[2*(st+i)+1]-t[2*(st+i-1)+1]);for(int i=1;i<len-1;i++){bool h1=eq(t[2*(st+i-1)],t[2*(st+i)]),h2=eq(t[2*(st+i)],t[2*(st+i+1)]);if(h1!=h2)e.bends++;}}
  else for(int k=0;k<count;k++){int s=f+k;if(secRole[s]!=1)continue;int bs=secStart[s],bl=secLen[s];for(int i=1;i<bl;i++)e.length+=fabsf(t[2*(bs+i)]-t[2*(bs+i-1)])+fabsf(t[2*(bs+i)+1]-t[2*(bs+i-1)+1]);for(int i=1;i<bl-1;i++){bool h1=eq(t[2*(bs+i-1)],t[2*(bs+i)]),h2=eq(t[2*(bs+i)],t[2*(bs+i+1)]);if(h1!=h2)e.bends++;}}
 }
 int horizontal=0,vertical=0;for(int q=0;q<nr;q++)if(!bidir[q]){int sp=routeSrc[q],tp=routeDst[q];if(tp<0)continue;int sn=portNode[sp],tn=portNode[tp];if(sn==tn)continue;float dx=n[2*tn]-n[2*sn],dy=n[2*tn+1]-n[2*sn+1];if(dx<-.01f)horizontal+=2;if(fabsf(dx)<=.01f)horizontal++;int es=dx>=0?1:2,et=dx>=0?2:1;if(side[sp]!=es)horizontal++;if(side[tp]!=et)horizontal++;if(dy<-.01f)vertical+=2;if(fabsf(dy)<=.01f)vertical++;es=fabsf(dx)>.01f?(dx>=0?1:2):side[sp];et=dy>=0?3:4;if(side[sp]!=es)vertical++;if(side[tp]!=et)vertical++;}
 e.directionPenalty=(float)(horizontal<vertical?horizontal:vertical);
 e.objective=e.crossings*1000000.0+e.directionPenalty*1200.0+e.compactness+(e.length+52.0*e.bends)/100000.0;out[c]=e;
}
extern "C" __global__ void reduceWinner(const Eval* e,int n,int* out){if(blockIdx.x||threadIdx.x)return;int best=-1;double value=1e30;for(int i=0;i<n;i++)if(e[i].flags==0&&e[i].objective<value){best=i;value=e[i].objective;}*out=best;}
