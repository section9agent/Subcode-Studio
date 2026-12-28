// cdgdrive - lists optical drives and reports whether they can write CD+G.
// Part of Subcode Studio. Links with cdrdao's SCSI layer, so GPL-2.0-or-later.
#include <cstdio>
#include <cstring>
#include <string>
#include "ScsiIf.h"
static std::string esc(const std::string &s) {
    std::string o; for (unsigned char c : s) { if (c == '"' || c == '\\') { o += '\\'; o += c; } else if (c >= 32 && c < 127) o += c; } return o;
}
static bool feature(ScsiIf &s, unsigned f, u8 *d, int n, int *profile) {
    u8 cmd[10] = {0x46, 0x02}, b[64]; memset(b, 0, sizeof b);
    cmd[2] = f >> 8; cmd[3] = f; cmd[8] = 8 + n;
    if (s.sendCmd(cmd, 10, NULL, 0, b, 8 + n, 0) != 0) return false;
    if (profile) *profile = b[6] << 8 | b[7];
    unsigned len = (b[0] << 24 | b[1] << 16 | b[2] << 8 | b[3]);
    if (len < 8 || (unsigned)(b[8] << 8 | b[9]) != f) return false;
    memcpy(d, b + 8, n); return true;
}
int main(int argc, char **argv) {
    int n = 0; ScsiIf::ScanData *sd = NULL; ScsiIf::ScanData one;
    if (argc > 1) { one.dev = argv[1]; sd = &one; n = 1; } else sd = ScsiIf::scan(&n);
    printf("[");
    for (int i = 0; i < n; i++) {
        auto s = ScsiIf::create(sd[i].dev); s->setExclusive(false);
        int st = s->init(); int prof = 0; u8 f[16] = {0};
        bool have = st == 0 && feature(*s, 0x2e, f, 8, &prof);
        if (st == 0 && !have) { u8 t[8]; feature(*s, 0, t, 4, &prof); }
        int blank = -1, erasable = 0; long freeBlocks = 0;
        if (st == 0) {
            u8 c[10] = {0x51}, b[34]; memset(b, 0, sizeof b); c[8] = 34;
            if (s->sendCmd(c, 10, NULL, 0, b, 34, 0) == 0) {
                blank = (b[2] & 3) == 0; erasable = (b[2] >> 4) & 1;
                if (b[21] != 0xff && (b[21] || b[22])) freeBlocks = ((long)b[21] * 60 + b[22]) * 75 + b[23] - 150;
            }
        }
        printf("%s{\"dev\":\"%s\",\"vendor\":\"%s\",\"product\":\"%s\",\"revision\":\"%s\",\"open\":%s,"
               "\"cdMastering\":%s,\"rw\":%s,\"sao\":%s,\"raw\":%s,\"testWrite\":%s,\"bufe\":%s,"
               "\"profile\":%d,\"blank\":%s,\"erasable\":%s,\"capacity\":%ld}",
               i ? "," : "", esc(sd[i].dev).c_str(), esc(s->vendor()).c_str(), esc(s->product()).c_str(),
               esc(s->revision()).c_str(), st == 0 ? "true" : "false", have ? "true" : "false",
               f[4] & 1 ? "true" : "false", f[4] & 0x20 ? "true" : "false", f[4] & 0x08 ? "true" : "false",
               f[4] & 4 ? "true" : "false", f[4] & 0x40 ? "true" : "false", prof,
               blank < 0 ? "null" : blank ? "true" : "false", erasable ? "true" : "false", freeBlocks);
    }
    printf("]\n"); return 0;
}
