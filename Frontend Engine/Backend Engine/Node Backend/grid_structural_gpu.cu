#define NN 16
#define EE 32
#define PP 12
#define OPTIONS 10

struct Path { int n; float x[PP]; float y[PP]; };

__device__ unsigned mix(unsigned x) {
  x ^= x >> 16; x *= 0x7feb352du; x ^= x >> 15; x *= 0x846ca68bu; x ^= x >> 16; return x;
}
__device__ void push(Path& p, float x, float y) {
  if (p.n && fabsf(p.x[p.n-1]-x)<0.001f && fabsf(p.y[p.n-1]-y)<0.001f) return;
  if (p.n < PP) { p.x[p.n]=x; p.y[p.n]=y; p.n++; }
}
__device__ float segLength(const Path& p) {
  float result=0.f; for(int i=1;i<p.n;i++) result+=fabsf(p.x[i]-p.x[i-1])+fabsf(p.y[i]-p.y[i-1]); return result;
}
__device__ int bendCount(const Path& p) {
  int result=0,last=-1; for(int i=1;i<p.n;i++){int axis=fabsf(p.y[i]-p.y[i-1])<0.001f?0:1;if(last>=0&&last!=axis)result++;last=axis;}return result;
}
__device__ bool hitNode(const Path& p,int node,float* centers,const float* dims) {
  float cx=centers[node*2],cy=centers[node*2+1],l=cx-dims[node*2]*.5f,r=cx+dims[node*2]*.5f,t=cy-dims[node*2+1]*.5f,b=cy+dims[node*2+1]*.5f;
  for(int i=1;i<p.n;i++){
    float x1=p.x[i-1],y1=p.y[i-1],x2=p.x[i],y2=p.y[i];
    if(fabsf(y1-y2)<.001f){if(y1>t+.001f&&y1<b-.001f&&fminf(fmaxf(x1,x2),r)-fmaxf(fminf(x1,x2),l)>.001f)return true;}
    else if(fabsf(x1-x2)<.001f){if(x1>l+.001f&&x1<r-.001f&&fminf(fmaxf(y1,y2),b)-fmaxf(fminf(y1,y2),t)>.001f)return true;}
    else return true;
  }
  return false;
}
__device__ int pairContacts(const Path& a,const Path& b) {
  float px[PP*PP],py[PP*PP],ofixed[PP*PP],olo[PP*PP],ohi[PP*PP];int pc=0,oc=0;
  for(int i=1;i<a.n;i++) for(int j=1;j<b.n;j++) {
    float ax=a.x[i-1],ay=a.y[i-1],bx=a.x[i],by=a.y[i],cx=b.x[j-1],cy=b.y[j-1],dx=b.x[j],dy=b.y[j];
    bool ah=fabsf(ay-by)<.001f,bh=fabsf(cy-dy)<.001f;
    if(ah&&bh&&fabsf(ay-cy)<.001f){float lo=fmaxf(fminf(ax,bx),fminf(cx,dx)),hi=fminf(fmaxf(ax,bx),fmaxf(cx,dx));if(hi<lo-.001f)continue;if(hi-lo>.001f){bool seen=false;for(int k=0;k<oc;k++)if(fabsf(ofixed[k]-ay)<.001f&&fabsf(olo[k]-lo)<.001f&&fabsf(ohi[k]-hi)<.001f)seen=true;if(!seen){ofixed[oc]=ay;olo[oc]=lo;ohi[oc++]=hi;}}else{float x=(lo+hi)*.5f;bool seen=false;for(int k=0;k<pc;k++)if(fabsf(px[k]-x)<.001f&&fabsf(py[k]-ay)<.001f)seen=true;if(!seen){px[pc]=x;py[pc++]=ay;}}}
    else if(!ah&&!bh&&fabsf(ax-cx)<.001f){float lo=fmaxf(fminf(ay,by),fminf(cy,dy)),hi=fminf(fmaxf(ay,by),fmaxf(cy,dy));if(hi<lo-.001f)continue;if(hi-lo>.001f){bool seen=false;for(int k=0;k<oc;k++)if(fabsf(ofixed[k]-ax)<.001f&&fabsf(olo[k]-lo)<.001f&&fabsf(ohi[k]-hi)<.001f)seen=true;if(!seen){ofixed[oc]=ax;olo[oc]=lo;ohi[oc++]=hi;}}else{float y=(lo+hi)*.5f;bool seen=false;for(int k=0;k<pc;k++)if(fabsf(px[k]-ax)<.001f&&fabsf(py[k]-y)<.001f)seen=true;if(!seen){px[pc]=ax;py[pc++]=y;}}}
    else if(ah!=bh){float hx1=ah?ax:cx,hy=ah?ay:cy,hx2=ah?bx:dx,vy1=ah?cy:ay,vx=ah?cx:ax,vy2=ah?dy:by;if(vx>=fminf(hx1,hx2)-.001f&&vx<=fmaxf(hx1,hx2)+.001f&&hy>=fminf(vy1,vy2)-.001f&&hy<=fmaxf(vy1,vy2)+.001f){bool seen=false;for(int k=0;k<pc;k++)if(fabsf(px[k]-vx)<.001f&&fabsf(py[k]-hy)<.001f)seen=true;if(!seen){px[pc]=vx;py[pc++]=hy;}}}
  }
  return pc+oc;
}
__device__ int groupContacts(const Path& p,float l,float t,float r,float b) {
  int count=0;
  for(int i=1;i<p.n;i++){
    float x1=p.x[i-1],y1=p.y[i-1],x2=p.x[i],y2=p.y[i];
    if(fabsf(y1-y2)<.001f&&y1>t+.001f&&y1<b-.001f){if(l>=fminf(x1,x2)-.001f&&l<=fmaxf(x1,x2)+.001f)count++;if(r>=fminf(x1,x2)-.001f&&r<=fmaxf(x1,x2)+.001f)count++;}
    else if(fabsf(x1-x2)<.001f&&x1>l+.001f&&x1<r-.001f){if(t>=fminf(y1,y2)-.001f&&t<=fmaxf(y1,y2)+.001f)count++;if(b>=fminf(y1,y2)-.001f&&b<=fmaxf(y1,y2)+.001f)count++;}
  }
  return count;
}
__device__ Path routeCandidate(float x1,float y1,float x2,float y2,int option,float top,float bottom,float outerTop,float outerBottom,float left,float right) {
  Path p; p.n=0; push(p,x1,y1); float sx=x1+8.f,tx=x2-8.f; push(p,sx,y1);
  float channel;
  if(option==0)channel=y1;
  else if(option==1)channel=y2;
  else if(option==2)channel=roundf(((y1+y2)*.5f)/8.f)*8.f;
  else if(option==3)channel=top-8.f;
  else if(option==4)channel=bottom+8.f;
  else if(option==5)channel=outerTop-16.f;
  else if(option==6)channel=outerBottom+16.f;
  else if(option==7)channel=roundf((y1/8.f))*8.f+16.f;
  else if(option==8)channel=roundf((y2/8.f))*8.f-16.f;
  else channel=(mix((unsigned)(fabsf(x1*17.f+y2*31.f))*1009u)&1u)?top-24.f:bottom+24.f;
  push(p,sx,channel);push(p,tx,channel);push(p,tx,y2);push(p,x2,y2);return p;
}
__device__ int factorial(int n){int v=1;for(int i=2;i<=n;i++)v*=i;return v;}
__device__ int permutedRank(int rank,int count,int code) {
  if(count<=1)return 0; int pool[NN];for(int i=0;i<count;i++)pool[i]=i;int fact=factorial(count);if(fact)code%=fact;int out=0;
  for(int pos=0;pos<count;pos++){fact/=count-pos;int ix=fact?code/fact:0;code=fact?code%fact:0;if(ix>=count-pos)ix=count-pos-1;out=pool[ix];for(int k=ix;k<count-pos-1;k++)pool[k]=pool[k+1];}
  return out;
}

__device__ float evaluateCandidate(int candidate,unsigned seed,const float* dims,const int* edges,const int* groups,
  int nodes,int edgeCount,int groupCount,float* centersOut,int* portOrderOut,Path* routesOut,
  int* crossingOut,int* bendOut,float* lengthOut,int* channelOut) {
  int indegree[NN]={0},outdegree[NN]={0},groupCountNodes=0;float maxGroupW=0.f,maxGroupH=0.f,maxLeftW=0.f,maxRightW=0.f,maxOuterH=0.f;
  for(int e=0;e<edgeCount;e++){int a=edges[e*6],b=edges[e*6+1];outdegree[a]++;indegree[b]++;}
  for(int n=0;n<nodes;n++){if(groups[n]>=0){groupCountNodes++;maxGroupW=fmaxf(maxGroupW,dims[n*2]);maxGroupH=fmaxf(maxGroupH,dims[n*2+1]);}else{maxOuterH=fmaxf(maxOuterH,dims[n*2+1]);if(indegree[n]>=outdegree[n])maxLeftW=fmaxf(maxLeftW,dims[n*2]);else maxRightW=fmaxf(maxRightW,dims[n*2]);}}
  float groupWidth=groupCountNodes?2.f*maxGroupW+24.f:0.f;float groupOrigin=350.f-groupWidth*.5f;float groupLeft=groupOrigin-16.f,groupRight=groupOrigin+groupWidth+16.f;
  unsigned salt=seed^(unsigned)(candidate*0x9e3779b9u);int side[NN],projection[NN],groupColumn[NN];unsigned tie[NN];
  for(int n=0;n<nodes;n++){
    int sideVotes=0,projectionSum=0,projectionCount=0;tie[n]=mix(salt^(unsigned)(n*0xc2b2ae35u));groupColumn[n]=(int)(mix(salt^(unsigned)(n*0x85ebca6bu))&1u);
    for(int e=0;e<edgeCount;e++){
      int source=edges[e*6],target=edges[e*6+1],targetSide=(int)(mix(salt^(unsigned)(target*0x27d4eb2du))&1u);
      if(source==n){sideVotes+=targetSide?-1:1;projectionSum+=edges[e*6+4];projectionCount++;}
      if(target==n){sideVotes+=targetSide?1:-1;projectionSum+=edges[e*6+2];projectionCount++;}
    }
    side[n]=sideVotes>0?1:(sideVotes<0?0:(int)(tie[n]&1u));projection[n]=projectionCount?projectionSum/projectionCount:(int)(tie[n]%NN);
  }
  int groupRanks[NN]={0};
  for(int n=0;n<nodes;n++){
    float x,y;
    if(groups[n]>=0){int row=0;for(int j=0;j<nodes;j++)if(j!=n&&groups[j]>=0&&groupColumn[j]==groupColumn[n]&&(tie[j]<tie[n]))row++;x=groupOrigin+maxGroupW*.5f+groupColumn[n]*(maxGroupW+24.f);y=64.f+row*(maxGroupH+24.f);}
    else {int row=0;for(int j=0;j<nodes;j++)if(j!=n&&groups[j]<0&&side[j]==side[n]&&(projection[j]<projection[n]||(projection[j]==projection[n]&&tie[j]<tie[n])))row++;x=groupCountNodes?(side[n]?groupRight+16.f+dims[n*2]*.5f:groupLeft-16.f-dims[n*2]*.5f):(side[n]?620.f:80.f);y=64.f+row*(maxOuterH+24.f);}
    centersOut[n*2]=roundf(x/8.f)*8.f+fmodf(dims[n*2]*.5f,8.f);centersOut[n*2+1]=roundf(y/8.f)*8.f+fmodf(dims[n*2+1]*.5f,8.f);
  }
  for(int a=0;a<nodes;a++)for(int b=a+1;b<nodes;b++)if(fabsf(centersOut[a*2]-centersOut[b*2])<(dims[a*2]+dims[b*2])*.5f&&fabsf(centersOut[a*2+1]-centersOut[b*2+1])<(dims[a*2+1]+dims[b*2+1])*.5f)return 1.e20f;
  float frameL=1.e20f,frameR=-1.e20f,frameT=1.e20f,frameB=-1.e20f,outerT=1.e20f,outerB=-1.e20f,left=1.e20f,right=-1.e20f,top=1.e20f,bottom=-1.e20f;
  for(int n=0;n<nodes;n++){float x=centersOut[n*2],y=centersOut[n*2+1],l=x-dims[n*2]*.5f,r=x+dims[n*2]*.5f,t=y-dims[n*2+1]*.5f,b=y+dims[n*2+1]*.5f;left=fminf(left,l);right=fmaxf(right,r);top=fminf(top,t);bottom=fmaxf(bottom,b);if(groups[n]>=0){frameL=fminf(frameL,l);frameR=fmaxf(frameR,r);frameT=fminf(frameT,t);frameB=fmaxf(frameB,b);}}
  bool hasGroup=groupCount>0;
  if(hasGroup){frameL-=16.f;frameR+=16.f;frameT-=40.f;frameB+=16.f;for(int n=0;n<nodes;n++)if(groups[n]<0){float l=centersOut[n*2]-dims[n*2]*.5f,r=centersOut[n*2]+dims[n*2]*.5f,t=centersOut[n*2+1]-dims[n*2+1]*.5f,b=centersOut[n*2+1]+dims[n*2+1]*.5f;if(l<frameR+8.f&&r>frameL-8.f&&t<frameB+8.f&&b>frameT-8.f)return 1.e20f;}}
  outerT=top;outerB=bottom;
  int permutationCode=candidate%24;
  Path chosen[EE];int routeChannels[EE],routeOrders[EE];int crosses=0,bends=0;float length=0.f;int orderCode=permutationCode;
  // Each GPU candidate builds one complete route assignment. Port ranks bias
  // channel order; every chosen relation is then scored against every other.
  for(int e=0;e<edgeCount;e++){
    const int* edge=edges+e*6;int a=edge[0],b=edge[1],sp=edge[2],sourceCount=edge[3],tp=edge[4],targetCount=edge[5];
    int sourceSlot=sp,targetSlot=permutedRank(tp,targetCount,orderCode);
    float y1=roundf((centersOut[a*2+1]+((float(sourceSlot)-(sourceCount-1)*.5f)*8.f))/8.f)*8.f;
    float y2=roundf((centersOut[b*2+1]+((float(targetSlot)-(targetCount-1)*.5f)*8.f))/8.f)*8.f;
    float x1=centersOut[a*2]+dims[a*2]*.5f,x2=centersOut[b*2]-dims[b*2]*.5f;
    int channelStart=(int)(mix(salt^(unsigned)(e*0x27d4eb2du))%OPTIONS);channelStart=(channelStart+sourceSlot+targetSlot)%OPTIONS;bool foundRoute=false;
    for(int attempt=0;attempt<OPTIONS&&!foundRoute;attempt++){
      int channel=(channelStart+attempt)%OPTIONS;
      Path path=routeCandidate(x1,y1,x2,y2,channel,hasGroup?frameT:top,hasGroup?frameB:bottom,outerT,outerB,left,right);bool valid=true;
      for(int n=0;n<nodes;n++)if(n!=a&&n!=b&&hitNode(path,n,centersOut,dims)){valid=false;break;}
      if(hasGroup&&valid){int expected=(groups[a]>=0)!=(groups[b]>=0)?1:0;if(groupContacts(path,frameL,frameT,frameR,frameB)!=expected)valid=false;}
      if(valid){chosen[e]=path;routeChannels[e]=channel;routeOrders[e]=targetSlot;foundRoute=true;}
    }
    if(!foundRoute)return 1.e20f;
  }
  for(int a=0;a<edgeCount;a++){
    crosses+=0;bends+=bendCount(chosen[a]);length+=segLength(chosen[a]);
    for(int b=a+1;b<edgeCount;b++)crosses+=pairContacts(chosen[a],chosen[b]);
  }
  float width=right-left,height=bottom-top;float overflow=fmaxf(0.f,width-700.f)+fmaxf(0.f,height-700.f);float structure=0.f;
  // Common-neighbour ties receive a small distance cost to keep shared-service clusters legible.
  for(int a=0;a<nodes;a++)for(int b=a+1;b<nodes;b++){int shared=0;for(int i=0;i<edgeCount;i++)for(int j=0;j<edgeCount;j++)if(edges[i*6]==a&&edges[j*6]==b&&edges[i*6+1]==edges[j*6+1])shared++;if(shared)structure+=shared*(fabsf(centersOut[a*2]-centersOut[b*2])+fabsf(centersOut[a*2+1]-centersOut[b*2+1]))*.02f;}
  for(int i=0;i<edgeCount;i++){routesOut[i]=chosen[i];channelOut[i]=routeChannels[i];portOrderOut[i]=routeOrders[i];}*crossingOut=crosses;*bendOut=bends;*lengthOut=length;
  return crosses*1000000.f+bends*100.f+length+overflow*10.f+structure;
}

extern "C" __global__ void gridStructuralSearch(const float* dims,const int* edges,const int* groups,int nodes,int edgeCount,int groupCount,unsigned seed,int candidates,float* scores) {
  int candidate=(int)(blockIdx.x*blockDim.x+threadIdx.x);if(candidate>=candidates)return;
  float centers[NN*2],length=0.f;int orders[EE],channels[EE],cross=0,bend=0;Path routes[EE];
  scores[candidate]=evaluateCandidate(candidate,seed,dims,edges,groups,nodes,edgeCount,groupCount,centers,orders,routes,&cross,&bend,&length,channels);
}
extern "C" __global__ void gridStructuralReduce(const float* scores,int candidates,int* winner) {
  if(blockIdx.x||threadIdx.x)return;int best=0;float score=scores[0];for(int i=1;i<candidates;i++)if(scores[i]<score){score=scores[i];best=i;}*winner=best;
}
extern "C" __global__ void gridStructuralEmit(const float* dims,const int* edges,const int* groups,int nodes,int edgeCount,int groupCount,unsigned seed,int candidate,
  float* score,float* centers,int* portOrders,int* channels,int* crossings,int* bends,float* lengths,float* routePoints,int* routeCounts) {
  if(blockIdx.x||threadIdx.x)return;Path routes[EE];float length=0.f;int cross=0,bend=0;
  *score=evaluateCandidate(candidate,seed,dims,edges,groups,nodes,edgeCount,groupCount,centers,portOrders,routes,&cross,&bend,&length,channels);
  *crossings=cross;*bends=bend;*lengths=length;
  for(int e=0;e<edgeCount;e++){routeCounts[e]=routes[e].n;for(int p=0;p<PP;p++){int ix=e*PP*2+p*2;routePoints[ix]=p<routes[e].n?routes[e].x[p]:0.f;routePoints[ix+1]=p<routes[e].n?routes[e].y[p]:0.f;}}
}
