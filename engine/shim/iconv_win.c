/* Tiny iconv replacement on top of the Windows code page functions.
 * Whole-buffer conversions only, which is all cdrdao needs. */
#include <windows.h>
#include <errno.h>
#include <stdlib.h>
#include <string.h>
#include <ctype.h>
#include "iconv.h"
typedef struct { UINT to, from; } conv;
static UINT cp(const char *n) {
  char b[40]; int j = 0;
  for (; *n && *n != '/' && j < 39; n++) if (isalnum((unsigned char)*n)) b[j++] = toupper((unsigned char)*n);
  b[j] = 0;
  if (!strcmp(b, "UTF8")) return 65001;
  if (!strcmp(b, "ASCII") || !strcmp(b, "USASCII")) return 20127;
  if (!strncmp(b, "ISO88591", 8) || !strcmp(b, "LATIN1")) return 28591;
  if (!strcmp(b, "SHIFTJIS") || !strcmp(b, "SJIS") || !strcmp(b, "MSJIS") || !strcmp(b, "CP932")) return 932;
  if (!strcmp(b, "EUCKR") || !strcmp(b, "CP949")) return 949;
  if (!strcmp(b, "GB2312") || !strcmp(b, "GBK") || !strcmp(b, "CP936")) return 936;
  return 0;
}
iconv_t iconv_open(const char *to, const char *from) {
  UINT t = cp(to), f = cp(from);
  if (!t || !f) { errno = EINVAL; return (iconv_t)-1; }
  conv *c = malloc(sizeof *c); c->to = t; c->from = f; return c;
}
int iconv_close(iconv_t c) { if (c != (iconv_t)-1) free(c); return 0; }
size_t iconv(iconv_t cd, char **in, size_t *il, char **out, size_t *ol) {
  conv *c = cd;
  if (!in || !*in || !*il) return 0;
  if (c->from == 20127) for (size_t i = 0; i < *il; i++) if ((unsigned char)(*in)[i] > 127) { errno = EILSEQ; return (size_t)-1; }
  int w = MultiByteToWideChar(c->from, c->from == 20127 || c->from == 28591 ? 0 : MB_ERR_INVALID_CHARS, *in, (int)*il, 0, 0);
  if (w <= 0) { errno = EILSEQ; return (size_t)-1; }
  WCHAR *b = malloc((w + 1) * sizeof(WCHAR));
  MultiByteToWideChar(c->from, 0, *in, (int)*il, b, w);
  BOOL lossy = FALSE;
  int n = WideCharToMultiByte(c->to, c->to == 65001 ? 0 : WC_NO_BEST_FIT_CHARS, b, w, 0, 0, 0, c->to == 65001 ? 0 : &lossy);
  if (n <= 0 || lossy) { free(b); errno = EILSEQ; return (size_t)-1; }
  if ((size_t)n > *ol) { free(b); errno = E2BIG; return (size_t)-1; }
  WideCharToMultiByte(c->to, 0, b, w, *out, n, 0, 0);
  free(b); *in += *il; *il = 0; *out += n; *ol -= n; return 0;
}
