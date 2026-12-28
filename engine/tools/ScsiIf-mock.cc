// Simulated MMC CD writer for testing: records everything sent to the "laser".
#include <cstdio>
#include <cstring>
#include <cstdlib>
#include "ScsiIf.h"
#include "log.h"
class M : public ScsiIf {
    u8 sense_[32]{}; u8 wp[0x38]{}; FILE *f = NULL, *cue = NULL; long expect = 0; bool first = true; bool norw = getenv("MOCK_NORW") != NULL;
  public:
    M(const std::string &d) { dev_ = d; maxDataLen_ = 64 * 1024; wp[0] = 5; wp[1] = 0x36; wp[2] = 1; wp[3] = 4; wp[4] = 8; }
    int init() override { return inquiry() ? 2 : 0; }
    int timeout(int) override { return 30; }
    const u8 *getSense(int &l) const override { l = 18; return sense_; }
    void printError() override { log_message(-2, "mock sense %x/%x/%x", sense_[2], sense_[12], sense_[13]); }
    int fail(int k, int a, int q) { memset(sense_, 0, 32); sense_[0] = 0x70; sense_[2] = k; sense_[7] = 10; sense_[12] = a; sense_[13] = q; return 2; }
    int sendCmd(const u8 *c, int, const u8 *out, int outLen, u8 *in, int inLen, int) override {
        u8 b[512]; memset(b, 0, sizeof b); int n = 0;
        switch (c[0]) {
        case 0x12: b[0] = 5; b[1] = 0x80; memcpy(b + 8, "MOCK    ", 8); memcpy(b + 16, "CDG WRITER      ", 16); memcpy(b + 32, "1.0 ", 4); n = 0x2c; break;
        case 0x46: {
            unsigned ft = c[2] << 8 | c[3]; b[3] = 4; b[7] = 9; n = 8;
            if (ft == 0x2e) { b[3] = 12; b[9] = 0x2e; b[10] = 3; b[11] = 4; b[12] = norw ? 0x6e : 0x6f; b[13] = 0; b[14] = 0x0c; n = 16; }
            break; }
        case 0x5a: {
            int pg = c[2] & 0x3f;
            if (pg == 5) { b[1] = 6 + 0x38; memcpy(b + 8, wp, 0x38); n = 8 + 0x38; }
            else if (pg == 0x2a) { b[1] = 6 + 28; b[8] = 0x2a; b[9] = 26; b[10] = 7; b[11] = 7; b[12] = 0x71; b[13] = 0xff; b[16] = 0x21; b[17] = 0x13; b[20] = 8; b[26] = 0x21; b[27] = 0x13; b[28] = 0x21; b[29] = 0x13; n = 36; }
            else return fail(5, 0x24, 0);
            break; }
        case 0x55: if ((out[8] & 0x3f) == 5) { memcpy(wp, out + 8, 0x38); fprintf(stderr, "[mock] write type %d, block type %d, test %d\n", wp[2] & 15, wp[4] & 15, wp[2] >> 4 & 1); } return 0;
        case 0x51: b[1] = 32; b[2] = 0; b[3] = b[4] = b[5] = b[6] = 1; b[17] = 97; b[18] = 15; b[19] = 0; b[21] = 79; b[22] = 59; b[23] = 74; n = 34; break;
        case 0x52: b[1] = 34; b[2] = 1; b[3] = 1; b[6] = 0x40; b[7] = 1; { long f0 = 359849; b[16] = f0 >> 24; b[17] = f0 >> 16; b[18] = f0 >> 8; b[19] = f0; } n = 36; break;
        case 0x5c: { long s = 2 << 20; b[1] = 10; b[5] = s >> 16; b[6] = s >> 8; b[7] = s; b[9] = s >> 16; b[10] = s >> 8; b[11] = s; n = 12; break; }
        case 0x5d: { cue = fopen((std::string(getenv("MOCK_OUT")) + ".cuesheet").c_str(), "wb");
            for (int i = 0; i < outLen; i += 8) if (norw && (out[i + 3] & 0xc0)) return fail(5, 0x26, 0);
            fwrite(out, 1, outLen, cue); fclose(cue); return 0; }
        case 0x2a: {
            int lba = c[2] << 24 | c[3] << 16 | c[4] << 8 | c[5]; int cnt = c[7] << 8 | c[8];
            if (!f) f = fopen(getenv("MOCK_OUT"), "wb");
            if (!first && lba != expect) { fprintf(stderr, "[mock] gap in LBA: got %d expected %ld\n", lba, expect); return fail(5, 0x21, 2); }
            first = false; expect = lba + cnt;
            int hdr[3] = {lba, cnt, outLen / cnt}; fwrite(hdr, 4, 3, f); fwrite(out, 1, outLen, f); fflush(f); return 0; }
        case 0x43: if ((c[9] >> 6) == 2 || (c[2] & 15) == 4) { b[1] = 0x1a; b[6] = 0x80; b[8] = 97; b[9] = 15; b[10] = 0; b[12] = 79; b[13] = 59; b[14] = 74; n = 28; break; } return fail(5, 0x24, 0);
        case 0xbe: case 0x42: case 0xac: return fail(5, 0x20, 0);
        default: return 0;
        }
        if (in) memcpy(in, b, inLen < (int)sizeof b ? inLen : (int)sizeof b); (void)n; return 0;
    }
};
std::shared_ptr<ScsiIf> ScsiIf::create(const std::string &d) { return std::make_shared<M>(d); }
ScsiIf::ScanData *ScsiIf::scan(int *len, char *) { *len = 1; auto *s = new ScanData[1]; s[0].dev = "MOCK"; s[0].vendor = "MOCK"; s[0].product = "CDG WRITER"; s[0].revision = "1.0"; return s; }
