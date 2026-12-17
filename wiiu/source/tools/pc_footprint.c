// macOS process footprint sampler: own runner's WebKit processes only.
#include <stdio.h>
#include <stdlib.h>
#include <stdint.h>
#include <string.h>
#include <unistd.h>
#include <libproc.h>
#include <sys/resource.h>
int main(void) {
    int pids[8192]; int n=proc_listpids(PROC_ALL_PIDS,0,pids,sizeof(pids));
    if(n<=0) return 1;
    for(int i=0;i<n/(int)sizeof(int);i++) {
        int pid=pids[i]; if(pid<=0) continue;
        char path[PROC_PIDPATHINFO_MAXSIZE]={0};
        if(proc_pidpath(pid,path,sizeof(path))<=0) continue;
        if(!strstr(path,"WebKit")&&!strstr(path,"MiniBrowser")) continue;
        const char *name=strrchr(path,'/');name=name?name+1:path;
        struct rusage_info_v4 r={0};
        if(proc_pid_rusage(pid,RUSAGE_INFO_V4,(rusage_info_t*)&r)!=0) continue;
        printf("%d\t%s\t%llu\t%llu\t%llu\n",pid,name,(unsigned long long)r.ri_phys_footprint,(unsigned long long)r.ri_resident_size,(unsigned long long)r.ri_lifetime_max_phys_footprint);
    }
    return 0;
}
