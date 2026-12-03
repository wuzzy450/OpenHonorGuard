/* [web] Stand-ins for libraries NOpenALDrv expects but the browser build lacks.
 *
 * libxmp: NOpenALDrv plays tracker music (.umx) through it. KHG has no tracker
 * music (its soundtrack is CD audio, handled by web/app/music.js), so every
 * load fails and the driver plays sound effects only.
 *
 * EFX (reverb): Emscripten's OpenAL (Web Audio) does not implement the EFX
 * extension. The shell sets UseReverb=False so these are never reached; they
 * exist so the driver links, and do nothing if called. */
#define AL_ALEXT_PROTOTYPES
#include "AL/al.h"
#include "AL/alc.h"
#include "AL/efx.h"
#include "xmp.h"

static char ctx_dummy;
xmp_context xmp_create_context(void) { return &ctx_dummy; }
void xmp_free_context(xmp_context c) { (void)c; }
int xmp_load_module_from_memory(xmp_context c, const void *m, long n) { (void)c; (void)m; (void)n; return -XMP_ERROR_FORMAT; }
void xmp_release_module(xmp_context c) { (void)c; }
int xmp_start_player(xmp_context c, int r, int f) { (void)c; (void)r; (void)f; return -XMP_ERROR_STATE; }
int xmp_play_buffer(xmp_context c, void *b, int n, int l) { (void)c; (void)b; (void)n; (void)l; return -XMP_END; }
void xmp_end_player(xmp_context c) { (void)c; }
int xmp_set_position(xmp_context c, int p) { (void)c; (void)p; return 0; }
int xmp_set_player(xmp_context c, int p, int v) { (void)c; (void)p; (void)v; return 0; }

AL_API void AL_APIENTRY alGenEffects(ALsizei n, ALuint *e) { for (ALsizei i = 0; i < n; i++) e[i] = 0; }
AL_API void AL_APIENTRY alDeleteEffects(ALsizei n, const ALuint *e) { (void)n; (void)e; }
AL_API void AL_APIENTRY alEffecti(ALuint e, ALenum p, ALint v) { (void)e; (void)p; (void)v; }
AL_API void AL_APIENTRY alEffectf(ALuint e, ALenum p, ALfloat v) { (void)e; (void)p; (void)v; }
AL_API void AL_APIENTRY alEffectfv(ALuint e, ALenum p, const ALfloat *v) { (void)e; (void)p; (void)v; }
AL_API void AL_APIENTRY alGenAuxiliaryEffectSlots(ALsizei n, ALuint *s) { for (ALsizei i = 0; i < n; i++) s[i] = 0; }
AL_API void AL_APIENTRY alDeleteAuxiliaryEffectSlots(ALsizei n, const ALuint *s) { (void)n; (void)s; }
AL_API void AL_APIENTRY alAuxiliaryEffectSloti(ALuint s, ALenum p, ALint v) { (void)s; (void)p; (void)v; }
