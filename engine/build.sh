#!/usr/bin/env bash
# Rebuilds the burning engine (cdrdao + our drive checker) for Linux and Windows.
# Ubuntu: sudo apt install build-essential g++-mingw-w64-x86-64 autoconf automake libtool pkg-config
set -e
cd "$(dirname "$0")"; HERE=$PWD; OUT=$HERE/../bin; WORK=${WORK:-$HERE/work}
CDRDAO_REV=be074845ddd89d4821253f3accbffff245a63876
mkdir -p "$WORK" "$OUT/linux" "$OUT/win"; cd "$WORK"
[ -d cdrdao ] || git clone https://github.com/cdrdao/cdrdao.git
(cd cdrdao && git checkout -q $CDRDAO_REV && sh ./autogen.sh)
OPT="--without-gcdmaster --without-ogg-support --without-mp3-support --without-flac-support --without-ao"
INC="-I$WORK/cdrdao -I$WORK/cdrdao/trackdb -I$WORK/cdrdao/dao"
rm -rf bl bw; mkdir bl bw
(cd bl && ../cdrdao/configure $OPT LDFLAGS=-static CXXFLAGS=-O2 && for d in trackdb paranoia dao; do make -C $d -j4; done)
g++ -O2 -std=c++17 -static -Ibl $INC "$HERE/tools/cdgdrive.cc" bl/dao/libdao.a bl/trackdb/libtrackdb.a -lpthread -o cdgdrive
M=x86_64-w64-mingw32; $M-gcc -O2 -I"$HERE/shim/include" -c "$HERE/shim/iconv_win.c" -o iconv_win.o; $M-ar rcs libiconv.a iconv_win.o
(cd bw && ../cdrdao/configure --host=$M $OPT CPPFLAGS="-I$HERE/shim/include" LDFLAGS="-static -L$WORK" CXXFLAGS=-O2 && for d in trackdb paranoia dao; do make -C $d -j4; done)
$M-g++ -O2 -std=c++17 -static -Ibw -I"$HERE/shim/include" $INC "$HERE/tools/cdgdrive.cc" bw/dao/libdao.a bw/trackdb/libtrackdb.a -L. -liconv -lws2_32 -o cdgdrive.exe
cp bl/dao/cdrdao cdgdrive "$OUT/linux/"; cp bw/dao/cdrdao.exe cdgdrive.exe "$OUT/win/"; strip "$OUT"/linux/*; $M-strip "$OUT"/win/*.exe
# Simulated CD writer for the tests
mkdir -p mock; cp bl/dao/libdao.a mock/; ar d mock/libdao.a ScsiIf-linux.o; g++ -O2 -std=c++17 -Ibl $INC -c "$HERE/tools/ScsiIf-mock.cc" -o mock/mock.o
G="-Wl,--start-group mock/libdao.a mock/mock.o bl/paranoia/libcdda_paranoia.a bl/trackdb/libtrackdb.a -Wl,--end-group"
g++ -static -o mock/cdrdao bl/dao/main.o $G; g++ -O2 -std=c++17 -static -Ibl $INC "$HERE/tools/cdgdrive.cc" $G -o mock/cdgdrive
