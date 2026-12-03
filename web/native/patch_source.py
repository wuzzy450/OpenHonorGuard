#!/usr/bin/env python3
"""Idempotent source patches for the UE1 -> wasm (web) port.

Applied to the clean fgsfdsfgs/UE1 checkout in web/vendor/ue1 before configuring.
Every edit is guarded so re-running the script is a no-op.

Scope so far: build-system changes, plus the launcher/platform deltas the
browser needs.
  * Exclude the WinSock-based IpDrv from the wasm build (KHG is single-player).
  * Stop linking NSDLDrv twice when BUILD_STATIC is on (wasm-ld rejects the
    duplicate symbols; the same fix exists in the Android port).
  * Base directory / package name overrides: a browser build has no executable
    path, so the engine looked for `/Unreal.ini` and died with `ConfigNotFound`.
    The launcher now supplies `<mounted game folder>/System/` and the game name
    from argv[0], exactly like the Windows build's `<install>/System/Khg.exe`.

KHG build-219 engine deltas are handled separately once the base boots.
"""

from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]  # web/
SRC = ROOT / "vendor" / "ue1" / "Source"


def patch(path: Path, old: str, new: str, label: str) -> bool:
    text = path.read_text(encoding="utf-8", errors="surrogateescape")
    if new in text:
        print(f"  = {label} (already applied)")
        return False
    if old not in text:
        print(f"  ! {label}: anchor not found in {path.name}", file=sys.stderr)
        return False
    path.write_text(text.replace(old, new, 1), encoding="utf-8", errors="surrogateescape")
    print(f"  + {label}")
    return True


def main() -> int:
    print(f"patching {SRC}")

    root_cmake = SRC / "CMakeLists.txt"
    patch(
        root_cmake,
        'option(USE_SDL "Use NSDLDrv instead of WinDrv" ON)',
        'option(USE_SDL "Use NSDLDrv instead of WinDrv" ON)\n'
        'option(BUILD_IPDRV "Build IpDrv (TCP/IP; unavailable under Emscripten)" ON)',
        "add BUILD_IPDRV option",
    )
    patch(
        root_cmake,
        "set(INSTALL_TARGETS Core Engine Render IpDrv Fire Unreal)",
        "set(INSTALL_TARGETS Core Engine Render Fire Unreal)\n"
        "if(BUILD_IPDRV)\n"
        "  list(APPEND INSTALL_TARGETS IpDrv)\n"
        "endif()",
        "make IpDrv conditional in INSTALL_TARGETS",
    )
    patch(
        root_cmake,
        "add_subdirectory(IpDrv)",
        "if(BUILD_IPDRV)\n"
        "  add_subdirectory(IpDrv)\n"
        "endif()",
        "make IpDrv subdirectory conditional",
    )

    launcher = SRC / "Unreal" / "CMakeLists.txt"
    patch(
        launcher,
        "target_link_libraries(${PROJECT_NAME} ${SDL2_LIBRARY} NSDLDrv)",
        "if(BUILD_STATIC)\n"
        "    # NSDLDrv is already pulled in via LINK_PACKAGES under --whole-archive.\n"
        "    # Linking it here as well makes lld see each driver symbol twice.\n"
        "    target_link_libraries(${PROJECT_NAME} ${SDL2_LIBRARY})\n"
        "  else()\n"
        "    target_link_libraries(${PROJECT_NAME} ${SDL2_LIBRARY} NSDLDrv)\n"
        "  endif()",
        "avoid duplicate NSDLDrv link under BUILD_STATIC",
    )

    patch_platform(SRC)
    patch_web_main_loop(SRC)
    patch_cutscenes(SRC)
    patch_build219(SRC)
    patch_quality(SRC)
    patch_web_mouse_menus(SRC)
    patch_hdr_look(SRC)
    patch_hdr_shadow(SRC)
    patch_ui_seams(SRC)  # after patch_hdr_look: anchors on its state block
    patch_web_input(SRC)
    patch_web_text_entry(SRC)  # after patch_web_input: anchors on its bridge
    return 0


def patch_cutscenes(src: Path) -> None:
    """Cutscenes: the native `playavi` command KHG's scripts issue.

    The retail handler decoded AVI through Windows VFW. Neither the AVI container
    nor its codecs exist in a browser, so the shell plays MP4s transcoded from
    the user's own discs (web/tools/transcode-movies.mjs) and the engine only
    parses the command and pauses the world while the clip has the screen.

    KHG's exact usages found in its packages:
        playavi intro.avi N None N None N None N None N
        playavi brief0102.avi Y None N None N None N None N
    Y assembles the ornate comm frame (buildup.avi), plays the clip into it, then
    tears it down (breakdn.avi); C continues an assembled frame; N is plain.
    """
    viewport = src / "NSDLDrv" / "Src" / "NSDLViewport.cpp"
    patch(
        viewport,
        "UBOOL UNSDLViewport::Exec( const char* Cmd, FOutputDevice* Out )\n"
        "{\n"
        "\tguard(UNSDLViewport::Exec);\n"
        "\tif( UViewport::Exec( Cmd, Out ) )\n"
        "\t{\n",
        "#ifdef __EMSCRIPTEN__\n"
        "#include <emscripten.h>\n"
        "\n"
        "// [web] The shell owns the screen while a cutscene plays. The engine asks for\n"
        "// it here and stops ticking until the shell calls khg_web_movie_done().\n"
        "extern \"C\" { extern int GWebMoviePlaying; }\n"
        "static int GWebSplashShown = 0;\n"
        "EM_JS( void, khg_web_play_movies, (const char* Spec), {\n"
        "\tconst text = UTF8ToString(Spec);\n"
        "\tif (Module.khgPlayMovies) Module.khgPlayMovies(text);\n"
        "\telse if (typeof console !== 'undefined') console.warn('khg: no movie player in the shell: ' + text);\n"
        "} );\n"
        "#endif\n"
        "\n"
        "UBOOL UNSDLViewport::Exec( const char* Cmd, FOutputDevice* Out )\n"
        "{\n"
        "\tguard(UNSDLViewport::Exec);\n"
        "#ifdef __EMSCRIPTEN__\n"
        "\tif( ParseCommand( &Cmd, \"playavi\" ) )\n"
        "\t{\n"
        "\t\t// Five file/flag pairs, \"None\" for an unused slot. Build a compact\n"
        "\t\t// \"FLAG:file;FLAG:file\" list for the shell and let it play them.\n"
        "\t\tchar Spec[1024] = \"\";\n"
        "\t\tfor( INT i=0; i<5; i++ )\n"
        "\t\t{\n"
        "\t\t\tchar File[256]=\"\", Flag[8]=\"\";\n"
        "\t\t\tif( !ParseToken( Cmd, File, ARRAY_COUNT(File), 1 ) )\n"
        "\t\t\t\tbreak;\n"
        "\t\t\tif( !ParseToken( Cmd, Flag, ARRAY_COUNT(Flag), 1 ) )\n"
        "\t\t\t\tFlag[0] = 0;\n"
        "\t\t\tif( !File[0] || !appStricmp( File, \"None\" ) )\n"
        "\t\t\t\tcontinue;\n"
        "\t\t\tchar One[300];\n"
        "\t\t\tappSprintf( One, \"%s%c:%s\", Spec[0] ? \";\" : \"\", Flag[0] ? Flag[0] : 'N', File );\n"
        "\t\t\tappStrcat( Spec, One );\n"
        "\t\t}\n"
        "\t\tif( Spec[0] )\n"
        "\t\t{\n"
        "\t\t\tdebugf( NAME_Log, \"playavi: %s\", Spec );\n"
        "\t\t\tGWebMoviePlaying = 1;\n"
        "\t\t\tkhg_web_play_movies( Spec );\n"
        "\t\t}\n"
        "\t\treturn 1;\n"
        "\t}\n"
        "\tif( ParseCommand( &Cmd, \"getsplash\" ) )\n"
        "\t{\n"
        "\t\t// KHG's HUD draws its startup logo splash and then the legal\n"
        "\t\t// disclaimers, but only when this answers \"false\" the first time;\n"
        "\t\t// SetSplash records that it has been shown. The retail executable\n"
        "\t\t// kept that bit, so without these the whole opening text is skipped.\n"
        "\t\tif( Out )\n"
        "\t\t\tOut->Log( GWebSplashShown ? \"true\" : \"false\" );\n"
        "\t\treturn 1;\n"
        "\t}\n"
        "\tif( ParseCommand( &Cmd, \"setsplash\" ) )\n"
        "\t{\n"
        "\t\tGWebSplashShown = 1;\n"
        "\t\treturn 1;\n"
        "\t}\n"
        "\tif( ParseCommand( &Cmd, \"prsq\" ) )\n"
        "\t{\n"
        "\t\t// KHG shipped on two discs and its menus ask which one is in the\n"
        "\t\t// drive before playing a clip or opening a mission:\n"
        "\t\t// \"mpgameplay\" for the play disc, \"mpinstall\" for the install\n"
        "\t\t// disc. There is no drive here — everything the game needs is\n"
        "\t\t// already mounted — so always answer for the play disc, which is\n"
        "\t\t// what unlocks the single-player missions and their briefings.\n"
        "\t\tif( Out )\n"
        "\t\t\tOut->Log( \"mpgameplay\" );\n"
        "\t\treturn 1;\n"
        "\t}\n"
        "#endif\n"
        "\tif( UViewport::Exec( Cmd, Out ) )\n"
        "{\n",
        "add the native playavi handler",
    )

    launch = src / "Unreal" / "Src" / "SDLLaunch.cpp"

    patch(
        launch,
        "static FWebMainLoop GWebMainLoop = { NULL, 0.0 };\n",
        "static FWebMainLoop GWebMainLoop = { NULL, 0.0 };\n"
        "\n"
        "// Non-zero while the shell is playing a cutscene: the world stops ticking\n"
        "// and the movie overlay owns the screen. The shell clears it (through\n"
        "// khg_web_movie_done) when the last clip ends or is skipped.\n"
        "extern \"C\" { int GWebMoviePlaying = 0; }\n"
        "extern \"C\" EMSCRIPTEN_KEEPALIVE void khg_web_movie_done( void )\n"
        "{\n"
        "\tGWebMoviePlaying = 0;\n"
        "}\n"
        "\n"
        "// [web] Music is Red Book CD audio on the retail disc. KHG's UnrealScript\n"
        "// sets the local pawn's CdTrack (PlayerPawn.ClientSetMusic, driven by the\n"
        "// CDMusicTimer actor) and the Windows build played that track with\n"
        "// mciSendCommand. Nothing in this engine does, so once per half second we\n"
        "// read the property and hand the number to the shell, which plays the\n"
        "// user's own TrackNN.ogg through Web Audio.\n"
        "EM_JS( void, khg_web_set_music, (int Track), {\n"
        "\tif (Module.khgSetMusic) Module.khgSetMusic(Track);\n"
        "} );\n"
        "\n"
        "// KHG's intro hall puts the player on a scripted camera path, but only\n"
        "// from KlingonIntro's two second timer: until then the pawn falls from\n"
        "// its PlayerStart, which reads as the camera dropping in. Hold it still\n"
        "// so the opening shot starts where the spawn is.\n"
        "static void HoldIntroCamera( void )\n"
        "{\n"
        "\tUGameEngine* Game = Cast<UGameEngine>( GWebMainLoop.Engine );\n"
        "\tUViewport* Viewport = ( Game && Game->Client ) ? Game->Client->CurrentViewport() : NULL;\n"
        "\tAActor* ViewActor = Viewport ? Viewport->Actor : NULL;\n"
        "\tif( !ViewActor || !ViewActor->Level || !ViewActor->Level->Game )\n"
        "\t\treturn;\n"
        "\tif( ViewActor->Level->TimeSeconds > 2.5\n"
        "\t\t|| appStricmp( ViewActor->Level->Game->GetClass()->GetName(), \"KlingonIntro\" )!=0 )\n"
        "\t\treturn;\n"
        "\tif( ViewActor->Physics==PHYS_Falling || ViewActor->Physics==PHYS_Walking )\n"
        "\t{\n"
        "\t\tViewActor->setPhysics( PHYS_None );\n"
        "\t\tViewActor->Velocity = FVector(0,0,0);\n"
        "\t\tViewActor->Acceleration = FVector(0,0,0);\n"
        "\t}\n"
        "}\n"
        "\n"
        "static INT  GWebMusicTrack = -2;\n"
        "static void UpdateWebMusic( void )\n"
        "{\n"
        "\tstatic DOUBLE NextCheck = 0.0;\n"
        "\tDOUBLE Now = appSeconds();\n"
        "\tif( Now < NextCheck )\n"
        "\t\treturn;\n"
        "\tNextCheck = Now + 0.5;\n"
        "\n"
        "\tUGameEngine* Game = Cast<UGameEngine>( GWebMainLoop.Engine );\n"
        "\tUViewport* Viewport = ( Game && Game->Client ) ? Game->Client->CurrentViewport() : NULL;\n"
        "\tAActor* ViewActor = Viewport ? Viewport->Actor : NULL;\n"
        "\tif( !ViewActor )\n"
        "\t\treturn;\n"
        "\n"
        "\tUProperty* TrackProp = NULL;\n"
        "\tfor( TFieldIterator<UProperty> It(ViewActor->GetClass()); It; ++It )\n"
        "\t\tif( appStricmp( It->GetName(), \"CdTrack\" )==0 )\n"
        "\t\t{\n"
        "\t\t\tTrackProp = *It;\n"
        "\t\t\tbreak;\n"
        "\t\t}\n"
                "\tif( TrackProp )\n"
        "\t{\n"
        "\t\tINT Track = *(BYTE*)( (BYTE*)ViewActor + TrackProp->Offset);\n"
        "\t\tif( Track != GWebMusicTrack )\n"
        "\t\t{\n"
        "\t\t\tGWebMusicTrack = Track;\n"
        "\t\t\tdebugf( NAME_Log, \"music: CD track %i\", Track );\n"
        "\t\t\tkhg_web_set_music( Track );\n"
        "\t\t}\n"
        "\t}\n"
        "}\n",
        "add the cutscene pause flag",
    )


def patch_build219(src: Path) -> None:
    """Native-surface deltas needed by KHG's build-219 packages."""
    untype = src / "Core" / "Inc" / "UnType.h"
    anchor = "\tvoid ExecLet( void* Var, FFrame& Stack );\n};\n\n" + UNSTRUCT_BANNER
    patch(
        untype,
        anchor,
        "\tvoid ExecLet( void* Var, FFrame& Stack );\n};\n\n" + STR_PROPERTY_DECL + UNSTRUCT_BANNER,
        "add UStrProperty declaration",
    )

    unprop = src / "Core" / "Src" / "UnProp.cpp"
    anchor = "IMPLEMENT_CLASS(UStringProperty);\n\n" + UNSTRUCT_BANNER
    patch(
        unprop,
        anchor,
        "IMPLEMENT_CLASS(UStringProperty);\n\n" + STR_PROPERTY_IMPL + UNSTRUCT_BANNER,
        "add UStrProperty implementation",
    )

    # build-219 declares natives this stock engine does not have. A script
    # function marked FUNC_Intrinsic with no hardcoded index is bound by name:
    # UFunction::Bind() asks the class package for the export
    # `int<Class>exec<Name>`, which AUTOREGISTER_INTRINSIC publishes. So each one
    # needs both the declaration in the class's INTRINSIC list and the handler.
    objbas = src / "Core" / "Inc" / "UnObjBas.h"
    patch(
        objbas,
        "\tINTRINSIC(execLog)\n",
        "\tINTRINSIC(execLog)\n"
        "\tINTRINSIC(execLogStr)\t\t\t// [web] build-219 Object.LogStr (name-bound native)\n"
        "\tINTRINSIC(execGreaterGreaterGreater_IntInt)\t// [web] build-219 >>> unsigned shift\n",
        "declare execLogStr + execGreaterGreaterGreater_IntInt",
    )

    corsc = src / "Core" / "Src" / "UnCorSc.cpp"
    patch(
        corsc,
        "AUTOREGISTER_INTRINSIC( UObject, 231, execLog );\n",
        "AUTOREGISTER_INTRINSIC( UObject, 231, execLog );\n"
        "\n"
        "// [web] build-219 Object.LogStr: a Log-equivalent string logger, declared\n"
        "// as a name-bound native (no hardcoded index), so it is bound by the\n"
        "// `intUObjectexecLogStr` export above rather than by intrinsic number. The\n"
        "// index only has to be a free slot in GIntrinsics.\n"
        "void UObject::execLogStr( FFrame& Stack, BYTE*& Result )\n"
        "{\n"
        "\tguardSlow(UObject::execLogStr);\n"
        "\n"
        "\tP_GET_STRING(S);\n"
        "\tP_GET_NAME_OPT(N,NAME_ScriptLog);\n"
        "\tP_FINISH;\n"
        "\n"
        '\tdebugf( (EName)N.GetIndex(), "%s", S );\n'
        "\n"
        "\tunguardexecSlow;\n"
        "}\n"
        "AUTOREGISTER_INTRINSIC( UObject, 600, execLogStr );\n"
        "\n"
        "// [web] build-219 Object '>>>': logical (unsigned) right shift, like '>>'\n"
        "// but without propagating the sign bit.\n"
        "void UObject::execGreaterGreaterGreater_IntInt( FFrame& Stack, BYTE*& Result )\n"
        "{\n"
        "\tguardSlow(UObject::execGreaterGreaterGreater_IntInt);\n"
        "\n"
        "\tP_GET_INT(A);\n"
        "\tP_GET_INT(B);\n"
        "\tP_FINISH;\n"
        "\n"
        "\t*(INT*)Result = (INT)( ((DWORD)A) >> B );\n"
        "\n"
        "\tunguardexecSlow;\n"
        "}\n"
        "AUTOREGISTER_INTRINSIC( UObject, 196, execGreaterGreaterGreater_IntInt );\n",
        "add execLogStr + execGreaterGreaterGreater_IntInt",
    )

    # Name the object a script's DynamicLoadObject() asks for. A missing
    # package here reports only a garbled Localize string, and the caller is
    # deep inside UnrealScript, so log the request before it throws.
    #
    # Also: "None" is how UnrealScript spells "no object" (an unset name
    # converted to a string), and build-219's pawn/menu code asks for it both
    # bare ("None") and package-qualified ("DMMaleSkins.None"). LoadObject has
    # no such case: it resolves the outer package, finds no such object, and
    # throws ObjectNotFound. A "None" name means a null result, so return that.
    patch(
        corsc,
        "\t*(UObject**)Result = GObj.LoadObject( Class, NULL, Name, NULL, LOAD_NoWarn | LOAD_KeepImports, NULL );\n",
        "\tdebugf( NAME_Log, \"DynamicLoadObject: %s as %s\", (const char*)Name, Class ? Class->GetName() : \"NULL\" );\n"
        "\t{\n"
        "\t\t// Compare only the trailing component, so both \"None\" and\n"
        "\t\t// \"Package.None\" are recognised.\n"
        "\t\tconst char* Leaf = (const char*)Name;\n"
        "\t\tfor( const char* P=Leaf; *P; P++ )\n"
        "\t\t\tif( *P=='.' )\n"
        "\t\t\t\tLeaf = P+1;\n"
        "\t\tif( !Leaf[0] || appStricmp( Leaf, \"None\" )==0 )\n"
        "\t\t\t*(UObject**)Result = NULL;\n"
        "\t\telse\n"
        "\t\t{\n"
        "\t\t\t// [web] A missing package/object is not fatal in the retail engine:\n"
        "\t\t\t// the script just gets None. Here the loader throws, and the throw\n"
        "\t\t\t// escaped the frame callback and stopped the game for good (M02\n"
        "\t\t\t// asks for the nonexistent music 'Title.Title' right after loading).\n"
        "\t\t\ttry\n"
        "\t\t\t{\n"
        "\t\t\t\t*(UObject**)Result = GObj.LoadObject( Class, NULL, Name, NULL, LOAD_NoWarn | LOAD_KeepImports, NULL );\n"
        "\t\t\t}\n"
        "\t\t\tcatch( ... )\n"
        "\t\t\t{\n"
        "\t\t\t\tdebugf( NAME_Warning, \"DynamicLoadObject: %s not found, returning None\", (const char*)Name );\n"
        "\t\t\t\t*(UObject**)Result = NULL;\n"
        "\t\t\t}\n"
        "\t\t}\n"
        "\t}\n",
        "log DynamicLoadObject requests + treat None as null",
    )

    # The intro cinematic runs once at launch, before the hall and the menu.
    # KHG drives its movies from UnrealScript, but the intro clip sits on a menu
    # path this port does not drive (with the handler in place the scripts are
    # still seen to issue `playavi` only for mission briefings), so start it
    # here, as the Android port does. The shell skips it when the clip is absent
    # or has not been transcoded from the user's own disc.
    launch = src / "Unreal" / "Src" / "SDLLaunch.cpp"
    patch(
        launch,
        "\t\tUEngine* Engine = InitEngine();\n"
        "\t\tif( !GIsRequestingExit )\n",
        "\t\tUEngine* Engine = InitEngine();\n"
        "#ifdef __EMSCRIPTEN__\n"
        "\t\t// [web] Play the intro cinematic once, over the hall, before the\n"
        "\t\t// menu. The world is paused while it runs, so the level's own\n"
        "\t\t// two second intro timer fires afterwards and the logo splash and\n"
        "\t\t// legal disclaimers follow the movie instead of hiding behind it.\n"
        "\t\tif( Engine->Client && Engine->Client->CurrentViewport() )\n"
        "\t\t\tEngine->Client->CurrentViewport()->Exec( \"playavi intro.avi N None N None N None N None N\", NULL );\n"
        "#endif\n"
        "\t\tif( !GIsRequestingExit )\n",
        "play the intro movie at launch",
    )

    # Canvas.StrLen exposes the existing C++ text-measuring helper to script,
    # which KHG's HUD and menus use to centre and wrap text.
    camera = src / "Engine" / "Inc" / "UnCamera.h"
    patch(
        camera,
        "\tINTRINSIC(execDrawText)\n",
        "\tINTRINSIC(execDrawText)\n"
        "\tINTRINSIC(execStrLen)\t// [web] build-219 Canvas.StrLen text measure\n",
        "declare Canvas.execStrLen",
    )
    patch(
        src / "Engine" / "Src" / "UnCanvas.cpp",
        "AUTOREGISTER_INTRINSIC( UCanvas, 465, execDrawText );\n",
        "AUTOREGISTER_INTRINSIC( UCanvas, 465, execDrawText );\n"
        "\n"
        "// [web] build-219 Canvas.StrLen( Text, NumChars, StartIndex, out XL, out YL )\n"
        "// measures a string with the canvas' current font.\n"
        "void UCanvas::execStrLen( FFrame& Stack, BYTE*& Result )\n"
        "{\n"
        "\tguard(UCanvas::execStrLen);\n"
        "\tP_GET_STRING(Text);\n"
        "\tP_GET_INT(NumChars);\n"
        "\tP_GET_INT(StartIndex);\n"
        "\tP_GET_INT_REF(XL);\n"
        "\tP_GET_INT_REF(YL);\n"
        "\tP_FINISH;\n"
        "\t*XL = *YL = 0;\n"
        "\tif( Font )\n"
        "\t\tStrLen( Font, *XL, *YL, Text, StartIndex, NumChars );\n"
        "\tunguardexec;\n"
        "}\n"
        "AUTOREGISTER_INTRINSIC( UCanvas, 467, execStrLen );\n",
        "add Canvas.execStrLen",
    )


def patch_platform(src: Path) -> None:
    """Launcher/platform deltas: base dir + package name overrides."""
    unlinker = src / "Core" / "Src" / "UnLinker.h"
    unplat = src / "Core" / "Src" / "UnPlat.cpp"
    patch(
        unplat,
        "// Get startup directory.\n"
        "CORE_API const char* appBaseDir()\n"
        "{\n"
        '\tstatic char BaseDir[1024]="";\n',
        "// [web] Base directory override.\n"
        "//\n"
        "// On Windows the base directory is derived from the executable's own path,\n"
        "// which is <install>\\System\\ because Khg.exe lives there. A browser build\n"
        "// has no such path: SDL_GetBasePath() points at the page, not at the mounted\n"
        "// game data, so the engine looked for /Unreal.ini and threw ConfigNotFound\n"
        "// while loading ini:Engine.Engine.GameEngine. The launcher supplies the\n"
        "// absolute System directory instead (see SDLLaunch.cpp).\n"
        "static char GOverrideBaseDir[1024] = \"\";\n"
        "\n"
        "CORE_API void appSetBaseDir( const char* Dir )\n"
        "{\n"
        "\tguard(appSetBaseDir);\n"
        "\tif( Dir )\n"
        "\t\tappStrncpy( GOverrideBaseDir, Dir, sizeof(GOverrideBaseDir) );\n"
        "\tunguard;\n"
        "}\n"
        "\n"
        "// Get startup directory.\n"
        "CORE_API const char* appBaseDir()\n"
        "{\n"
        "\tif( GOverrideBaseDir[0] )\n"
        "\t\treturn GOverrideBaseDir;\n"
        '\tstatic char BaseDir[1024]="";\n',
        "add appBaseDir override",
    )
    patch(
        unplat,
        "// Get launch package base name.\n"
        "CORE_API const char* appPackage()\n"
        "{\n"
        '\tstatic char AppPackage[256]="";\n'
        "\tif( !AppPackage[0] )",
        "// [web] Launch package override. The Windows build derives this from the\n"
        "// executable name (Khg.exe -> Khg, which selects System/Khg.ini and\n"
        "// System/Khg.log). Non-Windows builds hardcode \"Unreal\"; the launcher sets\n"
        "// the real name from argv[0] instead.\n"
        "static char GOverridePackage[256] = \"\";\n"
        "\n"
        "CORE_API void appSetPackage( const char* Name )\n"
        "{\n"
        "\tguard(appSetPackage);\n"
        "\tif( Name )\n"
        "\t\tappStrncpy( GOverridePackage, Name, sizeof(GOverridePackage) );\n"
        "\tunguard;\n"
        "}\n"
        "\n"
        "// Get launch package base name.\n"
        "CORE_API const char* appPackage()\n"
        "{\n"
        "\tif( GOverridePackage[0] )\n"
        "\t\treturn GOverridePackage;\n"
        '\tstatic char AppPackage[256]="\";\n'
        "\tif( !AppPackage[0] )",
        "add appPackage override",
    )

    unfile_h = src / "Core" / "Inc" / "UnFile.h"
    patch(
        unfile_h,
        "CORE_API const char* appPackage();\n",
        "CORE_API const char* appPackage();\n"
        "// [web] Launcher-supplied install layout (see UnPlat.cpp).\n"
        "CORE_API void appSetBaseDir( const char* Dir );\n"
        "CORE_API void appSetPackage( const char* Name );\n",
        "declare base dir/package setters",
    )

    launch = src / "Unreal" / "Src" / "SDLLaunch.cpp"
    patch(
        launch,
        '#include "Engine.h"\n',
        '#include "Engine.h"\n'
        "\n"
        "#ifdef __EMSCRIPTEN__\n"
        "#include <stdio.h>\n"
        "#include <sys/stat.h>\n"
        "#include <unistd.h>\n"
        "#endif\n",
        "include emscripten platform headers",
    )
    patch(
        launch,
        "\t// Remember arguments since we don't have GetCommandLine().\n"
        "\tappSetCmdLine( argc, argv );\n"
        "\tPlatformPreInit();\n",
        "\t// Remember arguments since we don't have GetCommandLine().\n"
        "#ifdef __EMSCRIPTEN__\n"
        "\t// [web] Reconstruct the Windows install layout.\n"
        "\t//\n"
        "\t// Khg.exe runs from <install>\\System\\, so its base directory is that\n"
        "\t// absolute path and the game name is the executable name, which selects\n"
        "\t// System/Khg.ini and System/Khg.log. A browser build has neither:\n"
        "\t// SDL_GetBasePath() points at the page rather than the mounted game data,\n"
        "\t// and Emscripten's callMain() puts a synthetic program path at argv[0]\n"
        "\t// with the caller's arguments after it. So `callMain(['Khg'])` means\n"
        "\t// \"run Khg.exe\": argv[1] is the executable name, and everything after\n"
        "\t// it is the engine command line.\n"
        "\t{\n"
        "\t\tchar Cwd[1024];\n"
        "\t\tif( getcwd( Cwd, sizeof(Cwd) ) )\n"
        "\t\t{\n"
        "\t\t\tchar SysDir[1200];\n"
        "\t\t\tsnprintf( SysDir, sizeof(SysDir), \"%s/System/\", Cwd );\n"
        "\t\t\tstruct stat St;\n"
        "\t\t\tif( stat( SysDir, &St )==0 && ( St.st_mode & S_IFMT )==S_IFDIR )\n"
        "\t\t\t\tappSetBaseDir( SysDir );\n"
        "\t\t}\n"
        "\t\tif( argc>1 && argv[1] && argv[1][0] && argv[1][0]!='-' )\n"
        "\t\t{\n"
        "\t\t\tchar Name[64];\n"
        "\t\t\tappStrncpy( Name, argv[1], sizeof(Name) );\n"
        "\t\t\tchar* End = appStrchr( Name, '.' );\n"
        "\t\t\tif( End )\n"
        "\t\t\t\t*End = 0;\n"
        "\t\t\tappSetPackage( Name );\n"
        "\t\t\t// Drop the executable name from the command line, exactly as Windows\n"
        "\t\t\t// does (GetCommandLine() skips it too).\n"
        "\t\t\tappSetCmdLine( argc-1, argv+1 );\n"
        "\t\t}\n"
        "\t\telse\n"
        "\t\t{\n"
        "\t\t\tappSetCmdLine( argc, argv );\n"
        "\t\t}\n"
        "\t}\n"
        "#else\n"
        "\tappSetCmdLine( argc, argv );\n"
        "#endif\n"
        "\tPlatformPreInit();\n",
        "set web base dir + package from argv",
    )

    # Name the package that fails to resolve. Failure messages travel through
    # appThrowf's varargs and surface as garbage in the browser, so log the
    # request before throwing.
    patch(
        src / "Core" / "Src" / "UnObj.cpp",
        "\tguard(FObjectManager::GetPackageLinker);\n",
        "\tguard(FObjectManager::GetPackageLinker);\n"
        '\tdebugf( NAME_Log, "GetPackageLinker: package=%s filename=%s flags=%i",\n'
        '\t\tInParent ? InParent->GetName() : "NULL", InFilename ? InFilename : "NULL", (INT)LoadFlags );\n',
        "log package linker requests",
    )

    # KHG's Klingons.u pulls in the Editor package, whose TransBuffer class is
    # native to the Windows-only Editor.dll. The editor is not part of this
    # build, and the class is never touched by gameplay, so satisfy the import
    # instead of failing the entire load. (The Android port does the same.)
    patch(
        unlinker,
        "\t\t\t\tif( !Import.Object && !SafeReplace )\n",
        "#ifdef __EMSCRIPTEN__\n"
        "\t\t\t\t// [web] Editor.TransBuffer is native to the Windows-only\n"
        "\t\t\t\t// Editor.dll, which this build does not contain. KHG's Klingons.u\n"
        "\t\t\t\t// still imports it (via the Editor package), but nothing in the\n"
        "\t\t\t\t// game uses it, so skip it rather than failing the whole load.\n"
        "\t\t\t\tif( !GIsEditor && Pkg && appStricmp( Pkg->GetName(), \"Editor\" )==0 && appStricmp( *Import.ObjectName, \"TransBuffer\" )==0 )\n"
        "\t\t\t\t{\n"
        '\t\t\t\t\tdebugf( NAME_Warning, "Ignoring editor-only import Editor.TransBuffer" );\n'
        "\t\t\t\t\tSafeReplace = 1;\n"
        "\t\t\t\t}\n"
        "#endif\n"
        "\t\t\t\tif( !Import.Object && !SafeReplace )\n",
        "skip the editor-only TransBuffer import",
    )

    # build-219 marks some classes intrinsic that this engine implements in
    # script instead (Engine.Light and friends), so there is no autoclass<Name>
    # export to bind. Warn and fall through to the superclass-constructor chase
    # so they behave as ordinary script classes, instead of fataling the load.
    patch(
        src / "Core" / "Src" / "UnClass.cpp",
        "\t\telse if( !GIsEditor )\n"
        '\t\t\tappErrorf( "Can\'t bind to intrinsic class %s", GetPathName() );\n',
        "\t\telse if( !GIsEditor )\n"
        "\t\t\t// [web] No autoclass export for this build-219 intrinsic class;\n"
        "\t\t\t// fall through to the superclass constructor below.\n"
        '\t\t\tdebugf( NAME_Warning, "[web] No native impl for intrinsic class %s; using script-class fallback", GetPathName() );\n',
        "intrinsic class bind falls back to script",
    )

    # Name the import that fails to resolve. Without this the loader's opaque
    # throw (an FString-based LocalizeError format) says nothing about which
    # build-219 native is missing, which is the main failure mode of Phase 1.
    patch(
        unlinker,
        '\t\t\t\t\tappThrowf( LocalizeError("FailedImport"), *Import.ClassName, *S, Import.SourceLinker->Filename );\n',
        "\t\t\t\t\tdebugf( NAME_Log, \"Failed import: %s.%s from %s\", *Import.ClassPackage, *S, Import.SourceLinker->Filename );\n"
        '\t\t\t\t\tappThrowf( LocalizeError("FailedImport"), *Import.ClassName, *S, Import.SourceLinker->Filename );\n',
        "log the name of a missing import",
    )


def patch_web_main_loop(src: Path) -> None:
    """Drive the engine from requestAnimationFrame instead of a blocking loop.

    The native build spins in MainLoop()'s while() until the player quits. In a
    browser that never returns to the event loop, so the page cannot paint or
    deliver input and the whole tab freezes the moment the menu would open.

    The tick itself is unchanged: it is called from an Emscripten main-loop
    callback, which Emscripten drives from requestAnimationFrame. MainLoop()
    then returns, and main() hands control back to the browser instead of
    shutting the engine down.
    """
    launch = src / "Unreal" / "Src" / "SDLLaunch.cpp"

    patch(
        launch,
        "#ifdef __EMSCRIPTEN__\n"
        "#include <stdio.h>\n",
        "#ifdef __EMSCRIPTEN__\n"
        "#include <emscripten.h>\n"
        "#include <stdio.h>\n",
        "include emscripten.h in the launcher",
    )

    patch(
        launch,
        "//\n"
        "// Unreal's main message loop.  All windows in Unreal receive messages\n"
        "// somewhere below this function on the stack.\n"
        "//\n"
        "void MainLoop( UEngine* Engine )\n"
        "{\n"
        "\tguard(MainLoop);\n"
        "\n"
        "\tGIsRunning = 1;\n"
        "\tDOUBLE OldTime = appSeconds();\n"
        "\twhile( GIsRunning && !GIsRequestingExit )\n"
        "\t{\n"
        "\t\t// Update the world.\n"
        "\t\tDOUBLE NewTime = appSeconds();\n"
        "\t\tEngine->Tick( NewTime - OldTime );\n"
        "\t\tOldTime = NewTime;\n"
        "\n"
        "\t\t// Enforce optional maximum tick rate.\n"
        "\t\tINT MaxTickRate = Engine->GetMaxTickRate();\n"
        "\t\tif( MaxTickRate )\n"
        "\t\t{\n"
        "\t\t\tDOUBLE Delta = (1.0/MaxTickRate) - (appSeconds()-OldTime);\n"
        "\t\t\tif( Delta > 0.0 )\n"
        "\t\t\t\tappSleep( Delta );\n"
        "\t\t}\n"
        "\t}\n"
        "\tGIsRunning = 0;\n"
        "\tunguard;\n"
        "}\n",
        "//\n"
        "// Unreal's main message loop.\n"
        "//\n"
        "#ifdef __EMSCRIPTEN__\n"
        "// [web] Browser main loop state. See MainLoop() for why the loop had to\n"
        "// become a callback.\n"
        "struct FWebMainLoop\n"
        "{\n"
        "\tUEngine* Engine;\n"
        "\tDOUBLE\t LastTime;\n"
        "};\n"
        "static FWebMainLoop GWebMainLoop = { NULL, 0.0 };\n"
        "\n"
        "static void WebMainLoopTick( void* Arg )\n"
        "{\n"
        "\tguard(WebMainLoopTick);\n"
        "\tif( !GIsRunning || GIsRequestingExit )\n"
        "\t{\n"
        "\t\tGIsRunning = 0;\n"
        "\t\temscripten_cancel_main_loop();\n"
        "\t}\n"
        "\telse if( GWebMoviePlaying )\n"
        "\t{\n"
        "\t\t// [web] A cutscene has the screen. Keep the clock current so the first\n"
        "\t\t// frame after it does not see the whole movie as one huge delta.\n"
        "\t\tGWebMainLoop.LastTime = appSeconds();\n"
        "\t}\n"
        "\telse\n"
        "\t{\n"
        "\t\tDOUBLE NewTime = appSeconds();\n"
        "\t\t// [web] An exception escaping a frame callback kills the browser\n"
        "\t\t// main loop and the game freezes with no visible error. Log it and\n"
        "\t\t// keep running, like the retail engine's script warnings.\n"
        "\t\ttry\n"
        "\t\t{\n"
        "\t\t\tGWebMainLoop.Engine->Tick( NewTime - GWebMainLoop.LastTime );\n"
        "\t\t}\n"
        "\t\tcatch( const char* Error )\n"
        "\t\t{\n"
        "\t\t\tdebugf( NAME_Warning, \"web: tick error: %s\", Error ? Error : \"?\" );\n"
        "\t\t}\n"
        "\t\tcatch( ... )\n"
        "\t\t{\n"
        "\t\t\tdebugf( NAME_Warning, \"web: tick error (unknown exception)\" );\n"
        "\t\t}\n"
        "\t\tGWebMainLoop.LastTime = NewTime;\n"
        "\t\tHoldIntroCamera();\n"
        "\t\tUpdateWebMusic();\n"
        "\t}\n"
        "\tunguard;\n"
        "}\n"
        "#endif\n"
        "\n"
        "//\n"
        "// Unreal's main message loop.  All windows in Unreal receive messages\n"
        "// somewhere below this function on the stack.\n"
        "//\n"
        "void MainLoop( UEngine* Engine )\n"
        "{\n"
        "\tguard(MainLoop);\n"
        "\n"
        "\tGIsRunning = 1;\n"
        "#ifdef __EMSCRIPTEN__\n"
        "\t// [web] Arm the animation-frame callback and return; main() then hands\n"
        "\t// control back to the browser rather than running ExitEngine().\n"
        "\tGWebMainLoop.Engine   = Engine;\n"
        "\tGWebMainLoop.LastTime = appSeconds();\n"
        "\t// A max tick rate of 0 means \"once per display refresh\".\n"
        "\temscripten_set_main_loop_arg( WebMainLoopTick, NULL, Max( Engine->GetMaxTickRate(), 0 ), 0 );\n"
        "#else\n"
        "\tDOUBLE OldTime = appSeconds();\n"
        "\twhile( GIsRunning && !GIsRequestingExit )\n"
        "\t{\n"
        "\t\t// Update the world.\n"
        "\t\tDOUBLE NewTime = appSeconds();\n"
        "\t\tEngine->Tick( NewTime - OldTime );\n"
        "\t\tOldTime = NewTime;\n"
        "\n"
        "\t\t// Enforce optional maximum tick rate.\n"
        "\t\tINT MaxTickRate = Engine->GetMaxTickRate();\n"
        "\t\tif( MaxTickRate )\n"
        "\t\t{\n"
        "\t\t\tDOUBLE Delta = (1.0/MaxTickRate) - (appSeconds()-OldTime);\n"
        "\t\t\tif( Delta > 0.0 )\n"
        "\t\t\t\tappSleep( Delta );\n"
        "\t\t}\n"
        "\t}\n"
        "\tGIsRunning = 0;\n"
        "#endif\n"
        "\tunguard;\n"
        "}\n",
        "run the main loop from requestAnimationFrame",
    )

    patch(
        launch,
        "\t\tUEngine* Engine = InitEngine();\n"
        "\t\tif( !GIsRequestingExit )\n"
        "\t\t\tMainLoop( Engine );\n"
        "\t\tExitEngine( Engine );\n",
        "\t\tUEngine* Engine = InitEngine();\n"
        "\t\tif( !GIsRequestingExit )\n"
        "\t\t\tMainLoop( Engine );\n"
        "#ifdef __EMSCRIPTEN__\n"
        "\t\t// [web] MainLoop armed the animation-frame callback and is still\n"
        "\t\t// running. Tearing the engine down here would end the game on its\n"
        "\t\t// first frame, so return and let the browser own the lifetime.\n"
        "\t\treturn 0;\n"
        "#endif\n"
        "\t\tExitEngine( Engine );\n",
        "keep the engine alive after main() returns",
    )


STR_PROPERTY_DECL = '''/*-----------------------------------------------------------------------------
	UStrProperty.  (dynamic FString-backed string)

	Klingon Honor Guard's build-219 Core.u declares this property class natively;
	this stock package-61 engine predates it (it models dynamic strings as a
	UStructProperty named "DynamicString"). Without the class, loading Core.u --
	and therefore InitEngine() -- dies on the unresolved import Core.StrProperty.
-----------------------------------------------------------------------------*/

class CORE_API UStrProperty : public UProperty
{
	DECLARE_CLASS_WITHOUT_CONSTRUCT(UStrProperty,UProperty,0)

	// Constructors.
	UStrProperty()
	{}
	UStrProperty( ECppProperty, INT InOffset, const char* InCategory, DWORD InFlags )
	:	UProperty( EC_CppProperty, InOffset, InCategory, InFlags )
	{}

	// UObject interface.
	void Serialize( FArchive& Ar );

	// UProperty interface.
	INT GetElementSize() const
	{
		return sizeof(FString);
	}
	void Link( FArchive& Ar, UProperty* Prev )
	{
		// The value is an FString, which begins with a pointer, so align it the
		// way the engine lays out native classes (pack(4) / pointer alignment)
		// rather than byte-wise like a fixed UStringProperty.
		Offset = Align( GetParentStruct()->PropertiesSize, sizeof(void*) );
	}
	UBOOL Identical( const void* A, const void* B ) const
	{
		const char* StrA = *(*(const FString*)A);
		const char* StrB = B ? *(*(const FString*)B) : "";
		return appStricmp( StrA, StrB )==0;
	}
	void SerializeItem( FArchive& Ar, void* Value ) const
	{
		Ar << *(FString*)Value;
	}
	void ExportCPPItem( FOutputDevice& Out ) const;
	void ExportTextItem( char* ValueStr, BYTE* PropertyValue, BYTE* DefaultValue, UBOOL HumanReadable );
	const char* ImportText( const char* Buffer, BYTE* Data, UBOOL HumanReadable ) const;
	void ExecLet( void* Var, FFrame& Stack );
};

'''

STR_PROPERTY_IMPL = '''/*-----------------------------------------------------------------------------
	UStrProperty.  (dynamic FString-backed string)

	See UnType.h: added so KHG's build-219 Core.u can bind its native StrProperty
	class. The class carries no persistent fields beyond UProperty (unlike
	UStringProperty, which serializes its fixed StringSize).
-----------------------------------------------------------------------------*/

void UStrProperty::Serialize( FArchive& Ar )
{
	guard(UStrProperty::Serialize);
	UProperty::Serialize( Ar );
	unguard;
}
void UStrProperty::ExportCPPItem( FOutputDevice& Out ) const
{
	guard(UStrProperty::ExportCPPItem);
	Out.Log( "FString" );
	unguard;
}
void UStrProperty::ExportTextItem( char* ValueStr, BYTE* PropertyValue, BYTE* DefaultValue, UBOOL HumanReadable )
{
	guard(UStrProperty::ExportTextItem);
	const char* Str = *(*(const FString*)PropertyValue);
	if( HumanReadable )
		appStrcpy( ValueStr, Str );
	else
		appSprintf( ValueStr, "\\"%s\\"", Str );
	unguard;
}
const char* UStrProperty::ImportText( const char* Buffer, BYTE* Data, UBOOL HumanReadable ) const
{
	guard(UStrProperty::ImportText);
	if( HumanReadable )
	{
		*(FString*)Data = FString( Buffer );
		Buffer += appStrlen( Buffer );
	}
	else
	{
		char Temp[256];
		Buffer = ReadToken( Buffer, Temp );
		if( !Buffer )
			return NULL;
		*(FString*)Data = FString( Temp );
	}
	return Buffer;
	unguard;
}
void UStrProperty::ExecLet( void* Var, FFrame& Stack )
{
	guardSlow(UStrProperty::ExecLet);

	// Evaluate the right-hand side into a temporary buffer, then assign it into
	// the destination FString.
	BYTE Buffer[MAX_STRING_CONST_SIZE], *Val=Buffer;
	Stack.Step( Stack.Object, Val );
	if( Var )
		*(FString*)Var = FString( (char*)Val );

	unguardSlow;
}
IMPLEMENT_CLASS(UStrProperty);

'''

UNSTRUCT_BANNER = (
    "/*-----------------------------------------------------------------------------\n"
    "\tUStructProperty.\n"
    "-----------------------------------------------------------------------------*/"
)



def patch_web_mouse_menus(src: Path) -> None:
    """[web] Mouse support for KHG's menus.

    The engine has no mouse path into a menu: UGameEngine::MousePosition() is
    empty, and the menu code only ever sees keys (Console state Menuing calls
    Menu.MenuProcessInput with the key that was pressed). Retail KHG menus are
    therefore keyboard only, which reads as "the mouse does nothing" in a
    browser. Translate the mouse into what the menus already understand:

      * vertical motion walks the highlight, one row per row height (KHG's own
        KlingonMenu.KDrawList: Spacing = Clamp(0.04*ClipY, 11*XRatio, 32*YRatio)),
        so the highlight follows the pointer;
      * the left button is Enter (activate the highlighted option);
      * the right button is Escape (back one menu).

    While dead, a click asks for the level restart the retail engine bound to
    Fire in its Dying state, so a death always has a way back to the level.
    """
    vp = src / "NSDLDrv" / "Src" / "NSDLViewport.cpp"

    patch(
        vp,
        "UBOOL UNSDLViewport::TickInput()\n",
        "#ifdef __EMSCRIPTEN__\n"
        "// [web] Non-zero while the shell plays a cutscene (set by the playavi handler\n"
        "// in SDLLaunch.cpp). A click must not restart the level underneath it.\n"
        "extern \"C\" { extern int GWebMoviePlaying; }\n"
        "#endif\n"
        "UBOOL UNSDLViewport::TickInput()\n",
        "viewport: cutscene flag for the menu mouse code",
    )

    patch(
        vp,
        "\tSDL_Event Ev;\n"
        "\tINT Tmp;\n"
        "\tconst FLOAT CurTime = appSeconds();\n"
        "\tconst FLOAT DeltaTime = CurTime - InputUpdateTime;\n",
        "\tSDL_Event Ev;\n"
        "\tINT Tmp;\n"
        "\tconst FLOAT CurTime = appSeconds();\n"
        "\tconst FLOAT DeltaTime = CurTime - InputUpdateTime;\n"
        "#ifdef __EMSCRIPTEN__\n"
        "\t// [web] Mouse in menus: see the button and motion cases below.\n"
        "\t// (UConsole is not a complete type in this file, and GetMainFrame is\n"
        "\t// UObject's, which is how the gamepad UI test reaches it too.)\n"
        "\tFMainFrame* Frame = Console ? ((UObject*)Console)->GetMainFrame() : NULL;\n"
        "\tconst UBOOL bInMenu = Frame && Frame->StateNode\n"
        "\t\t&& appStricmp( Frame->StateNode->GetName(), \"Menuing\" )==0;\n"
        "\tstatic FLOAT MenuWalk = 0.f;\n"
        "\tstatic INT MenuLastY = 0;\n"
        "\tif( !bInMenu )\n"
        "\t\tMenuWalk = 0;\n\n"
        "\t// [web] Tell the shell when a menu takes the screen (it hands the\n"
        "\t// cursor back) and when play resumes (it takes the pointer again).\n"
        "\t{\n"
        "\t\tstatic INT GWebLastMenu = -1;\n"
        "\t\tif( (INT)bInMenu != GWebLastMenu )\n"
        "\t\t{\n"
        "\t\t\tGWebLastMenu = (INT)bInMenu;\n"
        "\t\t\tEM_ASM({ if( Module.khgMenuMode ) Module.khgMenuMode($0); }, (int)bInMenu );\n"
        "\t\t}\n"
        "\t}\n\n"
        "\t// [web] Mouse shaping: sensitivity, invert Y and a spike clamp, read\n"
        "\t// once per tick from Module.khgInput (the shell's mouse settings).\n"
        "\t// (EM_ASM splits its code on commas outside parentheses, so no object\n"
        "\t// literal here: one assignment per line.)\n"
        "\tEM_ASM(\n"
        "\t\tvar i = Module.khgInput || {};\n"
        "\t\tModule.__khgMSens = (+i.sensitivity > 0) ? +i.sensitivity : 1;\n"
        "\t\tModule.__khgMClamp = Math.max(0, (+i.clamp) || 0);\n"
        "\t\tModule.__khgMInvert = i.invertY ? -1 : 1;\n"
        "\t);\n"
        "\tconst FLOAT WebSens = (FLOAT)EM_ASM_DOUBLE({ return Module.__khgMSens; });\n"
        "\tconst FLOAT WebClamp = (FLOAT)EM_ASM_DOUBLE({ return Module.__khgMClamp; });\n"
        "\tconst FLOAT WebInvert = (FLOAT)EM_ASM_DOUBLE({ return Module.__khgMInvert; });\n"
        "#endif\n",
        "viewport: menu mouse state",
    )

    patch(
        vp,
        "\t\t\tcase SDL_MOUSEBUTTONDOWN:\n"
        "\t\t\tcase SDL_MOUSEBUTTONUP:\n"
        "\t\t\t\tCauseInputEvent( MouseButtonMap[Ev.button.button], ( Ev.type == SDL_MOUSEBUTTONDOWN ) ? IST_Press : IST_Release );\n"
        "\t\t\t\tbreak;\n",
        "\t\t\tcase SDL_MOUSEBUTTONDOWN:\n"
        "\t\t\tcase SDL_MOUSEBUTTONUP:\n"
        "#ifdef __EMSCRIPTEN__\n"
        "\t\t\t\t// [web] A menu takes the buttons as Enter/Escape; it has no mouse\n"
        "\t\t\t\t// handling of its own (see the __EMSCRIPTEN__ block in TickInput).\n"
        "\t\t\t\tif( bInMenu )\n"
        "\t\t\t\t{\n"
        "\t\t\t\t\tif( Ev.type == SDL_MOUSEBUTTONDOWN )\n"
        "\t\t\t\t\t{\n"
        "\t\t\t\t\t\t// a click on empty space does nothing when the items are buttons\n"
        "\t\t\t\t\t\tif( Ev.button.button == SDL_BUTTON_LEFT\n"
        "\t\t\t\t\t\t\t&& ( SDL_GetRelativeMouseMode() || WebMenuItemAt( this, Actor, Ev.button.x, Ev.button.y ) != 0 ) )\n"
        "\t\t\t\t\t\t{\n"
        "\t\t\t\t\t\t\tCauseInputEvent( IK_Enter, IST_Press );\n"
        "\t\t\t\t\t\t\tCauseInputEvent( IK_Enter, IST_Release );\n"
        "\t\t\t\t\t\t}\n"
        "\t\t\t\t\t\telse if( Ev.button.button == SDL_BUTTON_RIGHT )\n"
        "\t\t\t\t\t\t{\n"
        "\t\t\t\t\t\t\tCauseInputEvent( IK_Escape, IST_Press );\n"
        "\t\t\t\t\t\t\tCauseInputEvent( IK_Escape, IST_Release );\n"
        "\t\t\t\t\t\t}\n"
        "\t\t\t\t\t}\n"
        "\t\t\t\t\tbreak;\n"
        "\t\t\t\t}\n"
        "\t\t\t\t// [web] Dead in single player: the retail Dying state restarted the\n"
        "\t\t\t\t// level on Fire, which is a mouse click. If the pawn left that state\n"
        "\t\t\t\t// nothing would respawn it, so a click asks for the same restart.\n"
        "\t\t\t\tif( Ev.type == SDL_MOUSEBUTTONDOWN && Ev.button.button == SDL_BUTTON_LEFT\n"
        "\t\t\t\t\t&& Actor && Actor->Health <= 0 && TravelURL == \"\" && !GWebMoviePlaying )\n"
        "\t\t\t\t{\n"
        "\t\t\t\t\tTravelURL = \"?restart\";\n"
        "\t\t\t\t\tTravelType = TRAVEL_Relative;\n"
        "\t\t\t\t\tbreak;\n"
        "\t\t\t\t}\n"
        "#endif\n"
        "\t\t\t\tCauseInputEvent( MouseButtonMap[Ev.button.button], ( Ev.type == SDL_MOUSEBUTTONDOWN ) ? IST_Press : IST_Release );\n"
        "\t\t\t\tbreak;\n",
        "viewport: menu mouse buttons",
    )

    patch(
        vp,
        "\t\t\tcase SDL_MOUSEMOTION:\n",
        "\t\t\tcase SDL_MOUSEMOTION:\n"
        "#ifdef __EMSCRIPTEN__\n"
        "\t\t\t\tif( bInMenu && !SDL_GetRelativeMouseMode() && WebMenuItemAt( this, Actor, Ev.motion.x, Ev.motion.y ) >= 0 )\n"
        "\t\t\t\t{\n"
        "\t\t\t\t\t// [web] the items are buttons: hovering one selected it\n"
        "\t\t\t\t\tMenuLastY = Ev.motion.y;\n"
        "\t\t\t\t\tMenuWalk = 0;\n"
        "\t\t\t\t\tbreak;\n"
        "\t\t\t\t}\n"
        "\t\t\t\tif( bInMenu )\n"
        "\t\t\t\t{\n"
        "\t\t\t\t\t// [web] Fallback for menus whose items were not found on screen:\n"
        "\t\t\t\t\t// walk the menu highlight with the pointer, one row per KHG\n"
        "\t\t\t\t\t// row height (KlingonMenu.KDrawList), so the highlight follows\n"
        "\t\t\t\t\t// the mouse and a click activates what is highlighted.\n"
        "\t\t\t\t\tconst FLOAT XR = SizeX / 640.f;\n"
        "\t\t\t\t\tconst FLOAT YR = SizeY / 480.f;\n"
        "\t\t\t\t\tFLOAT Spacing = Clamp( 0.04f * SizeY, 11.f * XR, 32.f * YR );\n"
        "\t\t\t\t\tif( Spacing < 8.f )\n"
        "\t\t\t\t\t\tSpacing = 8.f;\n"
        "\t\t\t\t\t// SDL hands over canvas CSS pixels, the rows are viewport pixels.\n"
        "\t\t\t\t\tconst INT CssH = EM_ASM_INT({\n"
        "\t\t\t\t\t\tvar c = Module['canvas'];\n"
        "\t\t\t\t\t\tif( !c ) return 0;\n"
        "\t\t\t\t\t\tvar r = c.getBoundingClientRect();\n"
        "\t\t\t\t\t\treturn r.height > 0 ? Math.round( r.height ) : 0;\n"
        "\t\t\t\t\t});\n"
        "\t\t\t\t\tconst FLOAT ToView = ( CssH > 0 ) ? SizeY / (FLOAT)CssH : 1.f;\n"
        "\t\t\t\t\tFLOAT Dy;\n"
        "\t\t\t\t\tif( SDL_GetRelativeMouseMode() )\n"
        "\t\t\t\t\t\tDy = Ev.motion.yrel;\n"
        "\t\t\t\t\telse\n"
        "\t\t\t\t\t\tDy = Ev.motion.y - MenuLastY;\n"
        "\t\t\t\t\tMenuLastY = Ev.motion.y;\n"
        "\t\t\t\t\tMenuWalk += Dy * ToView;\n"
        "\t\t\t\t\twhile( MenuWalk >= Spacing )\n"
        "\t\t\t\t\t{\n"
        "\t\t\t\t\t\tMenuWalk -= Spacing;\n"
        "\t\t\t\t\t\tCauseInputEvent( IK_Down, IST_Press );\n"
        "\t\t\t\t\t\tCauseInputEvent( IK_Down, IST_Release );\n"
        "\t\t\t\t\t}\n"
        "\t\t\t\t\twhile( MenuWalk <= -Spacing )\n"
        "\t\t\t\t\t{\n"
        "\t\t\t\t\t\tMenuWalk += Spacing;\n"
        "\t\t\t\t\t\tCauseInputEvent( IK_Up, IST_Press );\n"
        "\t\t\t\t\t\tCauseInputEvent( IK_Up, IST_Release );\n"
        "\t\t\t\t\t}\n"
        "\t\t\t\t\tbreak;\n"
        "\t\t\t\t}\n"
        "\t\t\t\tMenuLastY = Ev.motion.y; // absolute cursor base for the next menu\n"
        "#endif\n",
        "viewport: menu mouse hover",
    )




def patch_quality(src: Path) -> None:
    """[web] Image-quality and quality-of-life hooks driven by the shell settings.

    * Anisotropic filtering: the GLES driver only picks bilinear/trilinear.
      Read the level the shell asks for (Module.khgQuality.aniso) and clamp it
      to what WebGL reports for EXT_texture_filter_anisotropic.
    * MSAA: request a multisampled default framebuffer (WebGL `antialias`)
      when Module.khgQuality.msaa is set.
    * khg_web_exec(): run a console command on the current viewport from the
      shell (pause, brightness, FOV, ...).
    """
    gl = src / "NOpenGLESDrv" / "NOpenGLESDrv.cpp"
    patch(
        gl,
        '#include "SDL2/SDL.h"\n',
        '#include "SDL2/SDL.h"\n#ifdef __EMSCRIPTEN__\n#include <emscripten.h>\n#endif\n',
        "GL driver: emscripten include",
    )
    patch(
        gl,
        "\t\tglTexParameteri( GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, ( Info.NumMips > 1 ) ? GL_LINEAR_MIPMAP_LINEAR : GL_LINEAR );\n"
        "\t\tglTexParameteri( GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR );\n",
        "\t\tglTexParameteri( GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, ( Info.NumMips > 1 ) ? GL_LINEAR_MIPMAP_LINEAR : GL_LINEAR );\n"
        "\t\tglTexParameteri( GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR );\n"
        "#ifdef __EMSCRIPTEN__\n"
        "\t\t// [web] anisotropic filtering, level chosen in the shell settings.\n"
        "\t\tstatic GLfloat WebAniso = -1.0f;\n"
        "\t\tif( WebAniso < 0.0f )\n"
        "\t\t{\n"
        "\t\t\tWebAniso = (GLfloat)EM_ASM_DOUBLE({ return (Module.khgQuality && +Module.khgQuality.aniso) || 1; });\n"
        "\t\t\tGLfloat MaxAniso = 1.0f;\n"
        "\t\t\tif( SDL_GL_ExtensionSupported( \"GL_EXT_texture_filter_anisotropic\" ) )\n"
        "\t\t\t\tglGetFloatv( 0x84FF /*MAX_TEXTURE_MAX_ANISOTROPY_EXT*/, &MaxAniso );\n"
        "\t\t\tif( WebAniso > MaxAniso ) WebAniso = MaxAniso;\n"
        "\t\t\tdebugf( NAME_Init, \"web: anisotropic filtering %gx (max %gx)\", WebAniso, MaxAniso );\n"
        "\t\t}\n"
        "\t\tif( WebAniso > 1.0f && Info.Palette )\n"
        "\t\t\tglTexParameterf( GL_TEXTURE_2D, 0x84FE /*TEXTURE_MAX_ANISOTROPY_EXT*/, WebAniso );\n"
        "#endif\n",
        "GL driver: anisotropic filtering",
    )

    # Sound effects are mixed by the engine's OpenAL driver, so the shell's
    # ?mute (cutscenes and CD music are muted in the page) has to reach it:
    # main.js publishes Module.khgMuted before the engine starts and the
    # listener gain is zeroed here. Without this a muted run still fired.
    noal = src / "NOpenALDrv" / "NOpenALDrv.cpp"
    patch(
        noal,
        '#include "UnRender.h"\n',
        '#include "UnRender.h"\n'
        "#ifdef __EMSCRIPTEN__\n"
        "#include <emscripten.h>\n"
        "#endif\n",
        "NOpenALDrv: emscripten include",
    )
    patch(
        noal,
        "\talListenerf( AL_GAIN, MasterVolume / 255.f );\n",
        "\talListenerf( AL_GAIN, MasterVolume / 255.f );\n"
        "#ifdef __EMSCRIPTEN__\n"
        "\t// [web] Muted run (?mute in the shell): silence the whole mix.\n"
        "\tif( EM_ASM_INT({ return (typeof Module !== 'undefined' && Module.khgMuted) ? 1 : 0; }) )\n"
        "\t{\n"
        "\t\talListenerf( AL_GAIN, 0.f );\n"
        "\t\tdebugf( NAME_Init, \"web: audio muted by the shell\" );\n"
        "\t}\n"
        "#endif\n",
        "NOpenALDrv: honour the shell mute flag",
    )

    # Sound: build NOpenALDrv against Emscripten's OpenAL, with libxmp stubbed.
    patch(
        src / "NOpenALDrv" / "CMakeLists.txt",
        'set(SRC_FILES "NOpenALDrv.cpp")\n',
        'set(SRC_FILES "NOpenALDrv.cpp")\n'
        'if(EMSCRIPTEN AND KHG_WEB_XMP_STUB)\n'
        '  list(APPEND SRC_FILES "${KHG_WEB_XMP_STUB}")\n'
        'endif()\n',
        "NOpenALDrv: libxmp stub under Emscripten",
    )
    # The OpenAL driver streams tracker music on a thread. This build has no
    # threads and KHG has no tracker music, so do not start it.
    patch(
        src / "NOpenALDrv" / "NOpenALDrv.cpp",
        "\tMusicThreadRunning = true;\n\n\tMusicThread = appThreadSpawn(",
        "#ifdef __EMSCRIPTEN__\n"
        "\tMusicThread = nullptr; // [web] no threads; KHG has no tracker music\n"
        "\treturn;\n"
        "#endif\n"
        "\tMusicThreadRunning = true;\n\n\tMusicThread = appThreadSpawn(",
        "NOpenALDrv: no music thread in the browser",
    )
    patch(
        src / "Core" / "Src" / "UnThread.cpp",
        "#ifdef PLATFORM_PSVITA\n#define pthread_setname_np(t, n) do { } while(0)\n#endif\n",
        "#if defined(PLATFORM_PSVITA) || defined(__EMSCRIPTEN__)\n#define pthread_setname_np(t, n) do { } while(0)\n#endif\n",
        "UnThread: no thread names under Emscripten",
    )
    # ALC_SOFT_HRTF is the extension's presence macro (value 1), not the
    # context attribute ALC_HRTF_SOFT. Desktop OpenAL Soft tolerates it; the
    # browser implementation rejects the attribute list (ALC_INVALID_VALUE).
    patch(
        src / "NOpenALDrv" / "NOpenALDrv.cpp",
        "\t\tALC_SOFT_HRTF, UseHRTF,\n",
        "\t\tALC_HRTF_SOFT, UseHRTF, // [web] was ALC_SOFT_HRTF (the extension macro)\n",
        "NOpenALDrv: correct HRTF context attribute",
    )
    # Damage flash felt late and weak: on a hit the scripts set DesiredFlashFog
    # and FlashFog only eases toward it while the target is already fading, so
    # the visible peak came ~0.25 s after the hit at ~1/4 strength. Show the
    # stronger of the two so the red lands on the frame of the hit, then fades
    # exactly as before.
    patch(
        src / "Engine" / "Src" / "UnGame.cpp",
        "\tFPlane FlashFog   = Client->ScreenFlashes ? Viewport->Actor->FlashFog : FVector(0,0,0);\n",
        "\tFPlane FlashFog   = Client->ScreenFlashes ? Viewport->Actor->FlashFog : FVector(0,0,0);\n"
        "\tif( Client->ScreenFlashes ) // [web] immediate hit flash\n"
        "\t{\n"
        "\t\tconst FVector& D = Viewport->Actor->DesiredFlashFog;\n"
        "\t\tFlashFog.X = Max( FlashFog.X, D.X );\n"
        "\t\tFlashFog.Y = Max( FlashFog.Y, D.Y );\n"
        "\t\tFlashFog.Z = Max( FlashFog.Z, D.Z );\n"
        "\t}\n",
        "UnGame: damage flash shows on the frame of the hit",
    )
    # Screen flashes (damage red, pickups): the overlay quad sat exactly on the
    # near clip plane (z = 1, frustum near = 1) and was clipped away.
    patch(
        gl,
        "\tconst FLOAT Z = 1.f;\n\tconst FLOAT RFX2 = RProjZ;\n",
        "\tconst FLOAT Z = 2.f; // [web] 1.0 is the near plane: the flash was clipped\n\tconst FLOAT RFX2 = RProjZ;\n",
        "GL driver: screen flash in front of near plane",
    )
    vp = src / "NSDLDrv" / "Src" / "NSDLViewport.cpp"
    patch(
        vp,
        '#include "NSDLDrv.h"\n',
        '#include "NSDLDrv.h"\n#ifdef __EMSCRIPTEN__\n#include <emscripten.h>\n#endif\n',
        "SDL viewport: emscripten include",
    )
    patch(
        vp,
        "\t\t\tSDL_GL_SetAttribute( SDL_GL_CONTEXT_PROFILE_MASK, GLProfile );\n",
        "\t\t\tSDL_GL_SetAttribute( SDL_GL_CONTEXT_PROFILE_MASK, GLProfile );\n"
        "#ifdef __EMSCRIPTEN__\n"
        "\t\t\t// [web] MSAA from the shell settings (WebGL antialias flag).\n"
        "\t\t\tif( EM_ASM_INT({ return (Module.khgQuality && Module.khgQuality.msaa) ? 1 : 0; }) )\n"
        "\t\t\t{\n"
        "\t\t\t\tSDL_GL_SetAttribute( SDL_GL_MULTISAMPLEBUFFERS, 1 );\n"
        "\t\t\t\tSDL_GL_SetAttribute( SDL_GL_MULTISAMPLESAMPLES, 4 );\n"
        "\t\t\t}\n"
        "#endif\n",
        "SDL viewport: MSAA attribute",
    )
    # Mouse look: the engine only uses motion deltas while SDL is in relative
    # mode, and SDL's attempt to enter it at startup fails under Emscripten (no
    # window has mouse focus yet). When the page holds pointer lock the deltas
    # are real, so treat that as captured too.
    patch(
        vp,
        "\t\t\t\tif( !Client->FullscreenViewport && !SDL_GetRelativeMouseMode() )\n",
        "\t\t\t\tif( !Client->FullscreenViewport && !SDL_GetRelativeMouseMode()\n"
        "#ifdef __EMSCRIPTEN__\n"
        "\t\t\t\t\t&& !EM_ASM_INT({ return document.pointerLockElement ? 1 : 0; })\n"
        "#endif\n"
        "\t\t\t\t)\n",
        "SDL viewport: pointer lock counts as mouse capture",
    )
    launch = src / "Unreal" / "Src" / "SDLLaunch.cpp"
    patch(
        launch,
        "static void WebMainLoopTick( void* Arg )\n",
        "// [web] Run a console command on the current viewport (shell settings/QoL).\n"
        "extern \"C\" EMSCRIPTEN_KEEPALIVE int khg_web_exec( const char* Cmd )\n"
        "{\n"
        "\tUGameEngine* Game = Cast<UGameEngine>( GWebMainLoop.Engine );\n"
        "\tUViewport* Viewport = ( Game && Game->Client ) ? Game->Client->CurrentViewport() : NULL;\n"
        "\tif( !Viewport || !Cmd )\n"
        "\t\treturn 0;\n"
        "\tdebugf( NAME_Log, \"web exec: %s\", Cmd );\n"
        "\treturn Viewport->Exec( Cmd, &GWebExecOut ) ? 1 : 0;\n"
        "}\n\n"
        "// [web] One-line engine state for the shell / debugging.\n"
        "extern \"C\" EMSCRIPTEN_KEEPALIVE const char* khg_web_status( void )\n"
        "{\n"
        "\tstatic char Buf[512];\n"
        "\tUGameEngine* Game = Cast<UGameEngine>( GWebMainLoop.Engine );\n"
        "\tUViewport* Viewport = ( Game && Game->Client ) ? Game->Client->CurrentViewport() : NULL;\n"
        "\tAActor* A = Viewport ? Viewport->Actor : NULL;\n"
        "\tif( !A || !A->Level ) { appSprintf( Buf, \"no viewport actor\" ); return Buf; }\n"
        "\tappSprintf( Buf, \"level=%s time=%f pauser='%s' actor=%s state=%s physics=%i movie=%i\",\n"
        "\t\tA->Level->GetFullName(), A->Level->TimeSeconds, A->Level->Pauser, A->GetClass()->GetName(),\n"
        "\t\tA->GetMainFrame() && A->GetMainFrame()->StateNode ? A->GetMainFrame()->StateNode->GetName() : \"none\",\n"
        "\t\t(INT)A->Physics, GWebMoviePlaying );\n"
        "\tappSprintf( Buf + appStrlen(Buf), \" yaw=%i pitch=%i loc=(%.1f,%.1f,%.1f)\",\n"
        "\t\tA->Rotation.Yaw & 65535, A->Rotation.Pitch & 65535, A->Location.X, A->Location.Y, A->Location.Z );\n"
        "\tfor( TFieldIterator<UProperty> It(A->GetClass()); It; ++It )\n"
        "\t\tif( appStricmp(It->GetName(),\"FlashScale\")==0 || appStricmp(It->GetName(),\"FlashFog\")==0 )\n"
        "\t\t{\n"
        "\t\t\tFVector* V = (FVector*)((BYTE*)A + It->Offset);\n"
        "\t\t\tappSprintf( Buf + appStrlen(Buf), \" %s@%i=(%g,%g,%g)\", It->GetName(), It->Offset, V->X, V->Y, V->Z );\n"
        "\t\t}\n"
        "\tif( A->IsA(APlayerPawn::StaticClass) )\n"
        "\t\tappSprintf( Buf + appStrlen(Buf), \" native FlashScale@%i FlashFog@%i\",\n"
        "\t\t\t(INT)STRUCT_OFFSET(APlayerPawn,FlashScale), (INT)STRUCT_OFFSET(APlayerPawn,FlashFog) );\n"
        "\treturn Buf;\n"
        "}\n\n"
        "static void WebMainLoopTick( void* Arg )\n",
        "launcher: khg_web_exec + khg_web_status",
    )
    patch(
        launch,
        "// [web] Run a console command on the current viewport (shell settings/QoL).\n",
        "// [web] Console command output goes to the engine log.\n"
        "class FWebExecOut : public FOutputDevice\n"
        "{\n"
        "public:\n"
        "\tvoid WriteBinary( const void* Data, INT Length, EName MsgType=NAME_None )\n"
        "\t{\n"
        "\t\tchar Tmp[1024]; INT N = Min( Length, 1023 ); appMemcpy( Tmp, Data, N ); Tmp[N] = 0;\n"
        "\t\tdebugf( NAME_Log, \"exec> %s\", Tmp );\n"
        "\t}\n"
        "};\n"
        "static FWebExecOut GWebExecOut;\n\n"
        "// [web] Run a console command on the current viewport (shell settings/QoL).\n",
        "launcher: exec output device",
    )


def patch_ui_seams(src: Path) -> None:
    """[web] Remove the 1-px hairlines on menus and HUD.

    KHG builds its menu plate and HUD frames out of several stretched
    Canvas.DrawTile quads. Palettized textures use GL_REPEAT, so with bilinear
    filtering the outermost pixel of every stretched tile blends with the
    opposite edge of its texture, and every seam between tiles shows a line.
    Fix: a tile that shows its texture once gets GL_CLAMP_TO_EDGE (an earlier
    half-texel inset squeezed each tile by a texel, which put lines that cross
    a seam ~1 px out of line). Also dilate the RGB of masked (index-0) texels from their opaque
    neighbours so bilinear filtering does not pull a dark fringe into the
    alpha-tested edge of masked sprites.
    """
    gl = src / "NOpenGLESDrv" / "NOpenGLESDrv.cpp"
    patch(
        gl,
        "\tSetShader( CurrentShaderFlags );\n"
        "\n"
        "\tBeginPoly();\n"
        "\t\tAttribFloat3( RFX2 * Z * (X - Frame->FX2), RFY2 * Z * (Y - Frame->FY2), Z );\n",
        "\tSetShader( CurrentShaderFlags );\n"
        "\n"
        "\t// [web] a tile that shows its texture once (menu plates, HUD frames) is\n"
        "\t// clamped to its edges; with GL_REPEAT, bilinear filtering blended the\n"
        "\t// opposite texture edge into its border (hairlines at every tile seam).\n"
        "\t// Tiles that really repeat their texture keep GL_REPEAT.\n"
        "\t{\n"
        "\t\tconst FLOAT U0 = U * TexInfo[0].UMult, U1 = (U + UL) * TexInfo[0].UMult;\n"
        "\t\tconst FLOAT V0 = V * TexInfo[0].VMult, V1 = (V + VL) * TexInfo[0].VMult;\n"
        "\t\tconst INT Want = ( Min(U0, U1) > -0.001f && Max(U0, U1) < 1.001f &&\n"
        "\t\t                   Min(V0, V1) > -0.001f && Max(V0, V1) < 1.001f ) ? 1 : 0;\n"
        "\t\tFCachedTexture* Bind = BindMap.Find( TexInfo[0].CurrentCacheID );\n"
        "\t\tINT* Cur = Bind ? GWebTileWrap.Find( (INT)Bind->Id ) : nullptr;\n"
        "\t\tif( Bind && ( Cur ? *Cur : 0 ) != Want )\n"
        "\t\t{\n"
        "\t\t\tFlushTriangles();\n"
        "\t\t\tglActiveTexture( GL_TEXTURE0 );\n"
        "\t\t\tglBindTexture( GL_TEXTURE_2D, Bind->Id );\n"
        "\t\t\tconst GLint Mode = Want ? GL_CLAMP_TO_EDGE : GL_REPEAT;\n"
        "\t\t\tglTexParameteri( GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, Mode );\n"
        "\t\t\tglTexParameteri( GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, Mode );\n"
        "\t\t\tGWebTileWrap.Add( (INT)Bind->Id, Want );\n"
        "\t\t}\n"
        "\t}\n"
        "\n"
        "\tBeginPoly();\n"
        "\t\tAttribFloat3( RFX2 * Z * (X - Frame->FX2), RFY2 * Z * (Y - Frame->FY2), Z );\n",
        "GL driver: clamp single-shot 2D tiles",
    )
    patch(
        gl,
        "\t\t\t\tfor( DWORD i = 0; i < Count; ++i, ++Src )\n"
        "\t\t\t\t\t*Dst++ = *Src ? ( Pal[*Src] | ALPHA_MASK ) : 0;\n",
        "\t\t\t\tfor( DWORD i = 0; i < Count; ++i, ++Src )\n"
        "\t\t\t\t\t*Dst++ = *Src ? ( Pal[*Src] | ALPHA_MASK ) : 0;\n"
        "\t\t\t\t// [web] give transparent texels the colour of an opaque neighbour (alpha\n"
        "\t\t\t\t// stays 0) so bilinear filtering does not fringe the alpha-tested edge.\n"
        "\t\t\t\t{\n"
        "\t\t\t\t\tDWORD* Base = (DWORD*)_Compose;\n"
        "\t\t\t\t\tconst INT W = Mip->USize, H = Mip->VSize;\n"
        "\t\t\t\t\tfor( INT y = 0; y < H; ++y )\n"
        "\t\t\t\t\t\tfor( INT x = 0; x < W; ++x )\n"
        "\t\t\t\t\t\t{\n"
        "\t\t\t\t\t\t\tDWORD& P = Base[x + y * W];\n"
        "\t\t\t\t\t\t\tif( P & ALPHA_MASK ) continue;\n"
        "\t\t\t\t\t\t\tconst DWORD* N[4] = {\n"
        "\t\t\t\t\t\t\t\tx > 0     ? &Base[x - 1 + y * W] : nullptr,\n"
        "\t\t\t\t\t\t\t\tx < W - 1 ? &Base[x + 1 + y * W] : nullptr,\n"
        "\t\t\t\t\t\t\t\ty > 0     ? &Base[x + (y - 1) * W] : nullptr,\n"
        "\t\t\t\t\t\t\t\ty < H - 1 ? &Base[x + (y + 1) * W] : nullptr };\n"
        "\t\t\t\t\t\t\tfor( INT k = 0; k < 4; ++k )\n"
        "\t\t\t\t\t\t\t\tif( N[k] && ( *N[k] & ALPHA_MASK ) == ALPHA_MASK ) { P = *N[k] & ~ALPHA_MASK; break; }\n"
        "\t\t\t\t\t\t}\n"
        "\t\t\t\t}\n",
        "GL driver: dilate masked texel colour",
    )
    patch(
        gl,
        "static UBOOL GWebHdrBlended = false; // translucent/modulated pass: not graded\n",
        "static UBOOL GWebHdrBlended = false; // translucent/modulated pass: not graded\n"
        "// [web] wrap mode last set by DrawTile per GL texture id (1 = clamped)\n"
        "static TMap<INT, INT> GWebTileWrap;\n",
        "GL driver: DrawTile wrap-state cache",
    )
    patch(
        gl,
        "\t\tTexAlloc.Empty();\n"
        "\t\tBindMap.Empty();\n",
        "\t\tTexAlloc.Empty();\n"
        "\t\tBindMap.Empty();\n"
        "\t\tGWebTileWrap.Empty();\n",
        "GL driver: reset wrap-state cache on flush",
    )


def patch_web_input(src: Path) -> None:
    """[web] Mouse shaping and the shell's input bridge.

    Two jobs, both browser-specific:

    * The shell handles pointer look (a pointer-lock click, unadjusted
      movement, menus that need the cursor back), so it needs a way to drive
      engine input from JS: `khg_web_input_button()` / `khg_web_input_axis()`
      reach the same `CauseInputEvent` path SDL events use.
    * Mouse motion from SDL is shaped once per event with the shell's
      sensitivity / invert-Y / spike-clamp (Module.khgInput), and the wheel
      scrolls a menu the way the arrow keys do.

    The engine also reports menu entry/exit to the shell (Module.khgMenuMode)
    so the pointer can be released while a menu is up and re-acquired (with a
    fresh user gesture, which only the shell can ask for) when play resumes.

    SDL's own gamecontroller path is switched off under Emscripten: the shell
    drives every pad through the bridge so layouts, deadzones, curves and
    rumble stay in one place and no button arrives twice.
    """
    hdr = src / "NSDLDrv" / "Inc" / "NSDLDrv.h"
    patch(
        hdr,
        "\tUBOOL CauseInputEvent( INT iKey, EInputAction Action, FLOAT Delta=0.0 );\n};",
        "\tUBOOL CauseInputEvent( INT iKey, EInputAction Action, FLOAT Delta=0.0 );\n\n"
        "public:\n"
        "\t// [web] Shell input bridge: same paths the SDL events use, called\n"
        "\t// from JS through khg_web_input_* (see patch_web_input).\n"
        "\tvoid WebInputEvent( INT iKey, EInputAction Action, FLOAT Delta=0.0 );\n"
        "\tvoid WebInputReleaseAll();\n"
        "};",
        "SDL viewport: public input bridge",
    )

    vp = src / "NSDLDrv" / "Src" / "NSDLViewport.cpp"
    # The bridge sits at the top of the file: inserting it just above TickInput
    # would split the anchors that the cutscene and menu-mouse patches use
    # around that function, and a re-run would then duplicate them.
    patch(
        vp,
        "IMPLEMENT_CLASS( UNSDLViewport );\n",
        "IMPLEMENT_CLASS( UNSDLViewport );\n\n"
        "#ifdef __EMSCRIPTEN__\n"
        "// [web] The viewport currently ticking; the shell's bridge targets it.\n"
        "static UNSDLViewport* GWebInputViewport = NULL;\n\n"
        "void UNSDLViewport::WebInputEvent( INT iKey, EInputAction Action, FLOAT Delta )\n"
        "{\n"
        "\tCauseInputEvent( iKey, Action, Delta );\n"
        "}\n\n"
        "void UNSDLViewport::WebInputReleaseAll()\n"
        "{\n"
        "\tfor( INT Key = (INT)IK_Joy1; Key <= (INT)IK_Joy16; ++Key )\n"
        "\t\tCauseInputEvent( Key, IST_Release );\n"
        "\tCauseInputEvent( IK_JoyPovUp, IST_Release );\n"
        "\tCauseInputEvent( IK_JoyPovDown, IST_Release );\n"
        "\tCauseInputEvent( IK_JoyPovLeft, IST_Release );\n"
        "\tCauseInputEvent( IK_JoyPovRight, IST_Release );\n"
        "}\n\n"
        "extern \"C\" EMSCRIPTEN_KEEPALIVE int khg_web_input_ready( void )\n"
        "{\n"
        "\treturn GWebInputViewport ? 1 : 0;\n"
        "}\n\n"
        "extern \"C\" EMSCRIPTEN_KEEPALIVE void khg_web_input_button( int Key, int Down )\n"
        "{\n"
        "\tif( !GWebInputViewport )\n"
        "\t\treturn;\n"
        "\tGWebInputViewport->WebInputEvent( Key, Down ? IST_Press : IST_Release );\n"
        "}\n\n"
        "extern \"C\" EMSCRIPTEN_KEEPALIVE void khg_web_input_axis( int Key, float Value )\n"
        "{\n"
        "\tif( !GWebInputViewport )\n"
        "\t\treturn;\n"
        "\tGWebInputViewport->WebInputEvent( Key, IST_Axis, Value );\n"
        "}\n\n"
        "extern \"C\" EMSCRIPTEN_KEEPALIVE void khg_web_input_release_all( void )\n"
        "{\n"
        "\tif( GWebInputViewport )\n"
        "\t\tGWebInputViewport->WebInputReleaseAll();\n"
        "}\n"
        "#endif\n",
        "SDL viewport: shell input bridge",
    )
    # Remember the viewport that ticks, so the bridge targets it.
    patch(
        vp,
        "\tguard(UNSDLViewport::TickInput);\n",
        "\tguard(UNSDLViewport::TickInput);\n"
        "#ifdef __EMSCRIPTEN__\n"
        "\tGWebInputViewport = this;\n"
        "#endif\n",
        "SDL viewport: bridge viewport tracking",
    )

    patch(
        vp,
        "\t\t\t\t\tif( Ev.motion.xrel || Ev.motion.yrel )\n"
        "\t\t\t\t\t{\n"
        "\t\t\t\t\t\tClient->Engine->MouseDelta( this, ViewportButtonFlags, Ev.motion.xrel, -Ev.motion.yrel );\n"
        "\t\t\t\t\t\tif( Ev.motion.xrel ) CauseInputEvent( IK_MouseX, IST_Axis, Ev.motion.xrel );\n"
        "\t\t\t\t\t\tif( Ev.motion.yrel ) CauseInputEvent( IK_MouseY, IST_Axis, -Ev.motion.yrel );\n"
        "\t\t\t\t\t}\n",
        "\t\t\t\t\tif( Ev.motion.xrel || Ev.motion.yrel )\n"
        "\t\t\t\t\t{\n"
        "\t\t\t\t\t\tFLOAT DX = (FLOAT)Ev.motion.xrel;\n"
        "\t\t\t\t\t\tFLOAT DY = -(FLOAT)Ev.motion.yrel;\n"
        "#ifdef __EMSCRIPTEN__\n"
        "\t\t\t\t\t\t// [web] sensitivity, invert Y, and a clamp on single events: Chrome\n"
        "\t\t\t\t\t\t// can report a huge delta when the lock is regained or the window\n"
        "\t\t\t\t\t\t// is refocused, which used to snap the view round.\n"
        "\t\t\t\t\t\tDX *= WebSens;\n"
        "\t\t\t\t\t\tDY *= WebSens * WebInvert;\n"
        "\t\t\t\t\t\tif( WebClamp > 0.f )\n"
        "\t\t\t\t\t\t{\n"
        "\t\t\t\t\t\t\tif( DX > WebClamp ) DX = WebClamp;\n"
        "\t\t\t\t\t\t\telse if( DX < -WebClamp ) DX = -WebClamp;\n"
        "\t\t\t\t\t\t\tif( DY > WebClamp ) DY = WebClamp;\n"
        "\t\t\t\t\t\t\telse if( DY < -WebClamp ) DY = -WebClamp;\n"
        "\t\t\t\t\t\t}\n"
        "#endif\n"
        "\t\t\t\t\t\tClient->Engine->MouseDelta( this, ViewportButtonFlags, (INT)DX, (INT)DY );\n"
        "\t\t\t\t\t\tif( DX ) CauseInputEvent( IK_MouseX, IST_Axis, DX );\n"
        "\t\t\t\t\t\tif( DY ) CauseInputEvent( IK_MouseY, IST_Axis, DY );\n"
        "\t\t\t\t\t}\n",
        "SDL viewport: shaped mouse look",
    )

    # Menus scroll with the wheel, like the arrow keys.
    patch(
        vp,
        "\t\t\tcase SDL_MOUSEWHEEL:\n\t\t\t\tif( Ev.wheel.y )\n",
        "\t\t\tcase SDL_MOUSEWHEEL:\n"
        "#ifdef __EMSCRIPTEN__\n"
        "\t\t\t\t// [web] A menu scrolls its highlight; play keeps the weapon binds.\n"
        "\t\t\t\tif( bInMenu )\n"
        "\t\t\t\t{\n"
        "\t\t\t\t\tif( Ev.wheel.y > 0 )\n"
        "\t\t\t\t\t{\n"
        "\t\t\t\t\t\tCauseInputEvent( IK_Up, IST_Press );\n"
        "\t\t\t\t\t\tCauseInputEvent( IK_Up, IST_Release );\n"
        "\t\t\t\t\t}\n"
        "\t\t\t\t\telse if( Ev.wheel.y < 0 )\n"
        "\t\t\t\t\t{\n"
        "\t\t\t\t\t\tCauseInputEvent( IK_Down, IST_Press );\n"
        "\t\t\t\t\t\tCauseInputEvent( IK_Down, IST_Release );\n"
        "\t\t\t\t\t}\n"
        "\t\t\t\t\tbreak;\n"
        "\t\t\t\t}\n"
        "#endif\n"
        "\t\t\t\tif( Ev.wheel.y )\n",
        "SDL viewport: wheel scrolls menus",
    )

    # Side mouse buttons get a bindable identity instead of being dropped.
    patch(
        vp,
        "\t/* SDL_BUTTON_X1     */ IK_None,\n"
        "\t/* SDL_BUTTON_X2     */ IK_None\n",
        "\t/* SDL_BUTTON_X1     */ IK_MouseZ, // [web] bindable side buttons\n"
        "\t/* SDL_BUTTON_X2     */ IK_MouseW\n",
        "SDL viewport: side mouse buttons",
    )

    # The shell owns the gamepads; SDL must not read them too.
    client = src / "NSDLDrv" / "Src" / "NSDLClient.cpp"
    patch(
        client,
        "\tif ( SDL_Init( SDL_INIT_VIDEO | SDL_INIT_GAMECONTROLLER ) < 0 )\n"
        "\t{\n"
        "\t\tappErrorf( \"SDL_Init failed: %s\", SDL_GetError() );\n"
        "\t\tappExit();\n"
        "\t}\n\n"
        "\tatexit( SDL_Quit );\n\n"
        "\tif( SDL_NumJoysticks() > 0 )\n"
        "\t\tController = SDL_GameControllerOpen( 0 );\n\n"
        "\tSDL_GameControllerEventState( SDL_ENABLE );\n",
        "#ifdef __EMSCRIPTEN__\n"
        "\t// [web] The shell reads the Gamepad API and drives the engine through\n"
        "\t// khg_web_input_*: one path, any brand, any layout, and no chance of\n"
        "\t// a button arriving twice. SDL only does video here.\n"
        "\tif ( SDL_Init( SDL_INIT_VIDEO ) < 0 )\n"
        "#else\n"
        "\tif ( SDL_Init( SDL_INIT_VIDEO | SDL_INIT_GAMECONTROLLER ) < 0 )\n"
        "#endif\n"
        "\t{\n"
        "\t\tappErrorf( \"SDL_Init failed: %s\", SDL_GetError() );\n"
        "\t\tappExit();\n"
        "\t}\n\n"
        "\tatexit( SDL_Quit );\n\n"
        "#ifndef __EMSCRIPTEN__\n"
        "\tif( SDL_NumJoysticks() > 0 )\n"
        "\t\tController = SDL_GameControllerOpen( 0 );\n\n"
        "\tSDL_GameControllerEventState( SDL_ENABLE );\n"
        "#endif\n",
        "SDL client: shell owns the gamepads",
    )

    # Damage rumble: the hit flash already runs on the frame of the hit.
    patch(
        src / "Engine" / "Src" / "UnGame.cpp",
        '#include "EnginePrivate.h"\n',
        '#include "EnginePrivate.h"\n'
        '#ifdef __EMSCRIPTEN__\n'
        '#include <emscripten.h>\n'
        '#endif\n',
        "UnGame: emscripten include (rumble hook)",
    )
    # Anchored after the hit-flash block, so it does not split the anchor of
    # the flash patch in patch_hdr_look (a split anchor re-applies and
    # duplicates on the next run).
    patch(
        src / "Engine" / "Src" / "UnGame.cpp",
        "\tFlashScale.X = Clamp( FlashScale.X, 0.f, 1.f );\n",
        "#ifdef __EMSCRIPTEN__\n"
        "\t// [web] kick the pad when the player is hit: DesiredFlashFog is the\n"
        "\t// damage red the HUD is about to fade in. The shell decides whether\n"
        "\t// rumble is on and rate-limits the burst.\n"
        "\tif( Viewport->Actor->DesiredFlashFog.X > 0.01f )\n"
        "\t\tEM_ASM({ if( Module.khgHaptic ) Module.khgHaptic($0); }, (double)Viewport->Actor->DesiredFlashFog.X );\n"
        "#endif\n"
        "\tFlashScale.X = Clamp( FlashScale.X, 0.f, 1.f );\n",
        "UnGame: damage rumble hook",
    )


def patch_hdr_shadow(src: Path) -> None:
    """[web] Shadow detail: stop the HDR look crushing blacks.

    Two things turned dark areas into flat black:

      * auto-saturation mixed each channel away from luma and then clamped at
        zero, so the dim channel of a coloured shadow pixel (a dark blue wall,
        a red-lit corridor) was zeroed - the whole area read as pure black.
        It now keeps a floor at 85% of the lifted colour: saturation can still
        pull a channel down, but not to nothing.
      * nothing raised the near-blacks before they were quantised into the
        8-bit frame, so anything below ~1/255 rounded away. A luma-weighted
        gamma toe (Module.khgQuality.hdr.shadow, the shell's "Shadow detail"
        slider) lifts them, plus a small black level for surfaces the lighting
        left at exactly zero, which no curve can recover. Midtones and
        highlights are untouched.

    The toe lives outside the `uHdr.x > 0` gate, so shadow detail comes back in
    every mode - the tone-mapped look, real HDR output, and with the grade off
    (slider at 0 restores the previous image exactly). Blended passes
    (translucent/modulated) are still not touched, as with the grade itself
    (see patch_hdr_look, which owns the shared state).
    """
    drv = src / "NOpenGLESDrv"

    patch(
        drv / "NOpenGLESDrvPrivate.h",
        "\tUF_Brightness,\n\tUF_Hdr,\n\tUF_Texture0,",
        "\tUF_Brightness,\n\tUF_Hdr,\n\tUF_Hdr2,\n\tUF_Texture0,",
        "GL driver: UF_Hdr2 uniform (shadow detail)",
    )

    gl = drv / "NOpenGLESDrv.cpp"
    patch(
        gl,
        '"uMtx", "uBrightness", "uHdr", "uTexture0", "uTexture1", "uTexture2", "uTexture3"',
        '"uMtx", "uBrightness", "uHdr", "uHdr2", "uTexture0", "uTexture1", "uTexture2", "uTexture3"',
        "GL driver: uHdr2 uniform name",
    )
    patch(
        gl,
        "\t\tif( ShaderInfo->Uniforms[UF_Hdr] >= 0 )\n"
        "\t\t{\n"
        "\t\t\tFlushTriangles();\n"
        "\t\t\tglUniform4f( ShaderInfo->Uniforms[UF_Hdr], GWebHdrBlended ? 0.f : GWebHdr[0], GWebHdr[1], GWebHdr[2], GWebHdr[3] );\n"
        "\t\t}\n"
        "\t\tUniformsChanged[UF_Hdr] = false;\n"
        "\t}\n",
        "\t\tif( ShaderInfo->Uniforms[UF_Hdr] >= 0 )\n"
        "\t\t{\n"
        "\t\t\tFlushTriangles();\n"
        "\t\t\tglUniform4f( ShaderInfo->Uniforms[UF_Hdr], GWebHdrBlended ? 0.f : GWebHdr[0], GWebHdr[1], GWebHdr[2], GWebHdr[3] );\n"
        "\t\t}\n"
        "\t\tUniformsChanged[UF_Hdr] = false;\n"
        "\t}\n\n"
        "\tif( UniformsChanged[UF_Hdr2] )\n"
        "\t{\n"
        "\t\tif( ShaderInfo->Uniforms[UF_Hdr2] >= 0 )\n"
        "\t\t{\n"
        "\t\t\tFlushTriangles();\n"
        "\t\t\tglUniform4f( ShaderInfo->Uniforms[UF_Hdr2], GWebHdrBlended ? 0.f : GWebHdr2[0], 0.f, 0.f, 0.f );\n"
        "\t\t}\n"
        "\t\tUniformsChanged[UF_Hdr2] = false;\n"
        "\t}\n",
        "GL driver: upload uHdr2",
    )

    fs = drv / "FragmentShader.glsl.inc"
    patch(
        fs,
        "uniform HDRP vec4 uHdr;\n",
        "uniform HDRP vec4 uHdr;\n\n"
        "// [web] shadow detail: x = 0..1 lift (y..w reserved)\n"
        "uniform HDRP vec4 uHdr2;\n",
        "fragment shader: uHdr2",
    )
    patch(
        fs,
        "\tOut.rgb *= 0.5 + 1.5 * uBrightness;\n",
        "\tOut.rgb *= 0.5 + 1.5 * uBrightness;\n\n"
        "\t// [web] shadow detail: a luma-weighted gamma toe. Near-blacks are\n"
        "\t// lifted before the frame is quantised, so dark rooms keep their shape\n"
        "\t// instead of rounding to flat black; the highlight end is untouched\n"
        "\t// and uHdr2.x = 0 leaves the image exactly as it was.\n"
        "\tif( uHdr2.x > 0.001 )\n"
        "\t{\n"
        "\t\tHDRP vec3 S0 = max( vec3(Out.rgb), vec3(0.0) );\n"
        "\t\tHDRP float SL = dot( S0, vec3(0.2126, 0.7152, 0.0722) );\n"
        "\t\tHDRP float ShadowW = 1.0 - smoothstep( 0.0, 0.30, SL );\n"
        "\t\tHDRP float ShadowAmt = uHdr2.x * ShadowW * ShadowW;\n"
        "\t\tif( ShadowAmt > 0.001 )\n"
        "\t\t{\n"
        "\t\t\tOut.rgb = pow( S0, vec3(1.0 - 0.55 * ShadowAmt) );\n"
        "\t\t\t// ...and a small black level: a surface the lighting left at exactly\n"
        "\t\t\t// 0.0 cannot be recovered by any curve, so put it above the 8-bit\n"
        "\t\t\t// floor (about one step at the default setting).\n"
        "\t\t\tOut.rgb += vec3( ShadowAmt * 0.008 );\n"
        "\t\t}\n"
        "\t}\n",
        "fragment shader: shadow-detail toe",
    )


def patch_hdr_look(src: Path) -> None:
    """[web] "HDR look" grade (RTX-HDR-style SDR expansion) in the fragment shader.

    Module.khgQuality.hdr = {on, strength, peak, mid, saturation} is read every
    frame in Lock() and uploaded as uHdr. Blended passes (translucent,
    modulated) are not graded, so additive effects and modulation keep their
    neutral points. Off / strength 0 skips the grade entirely.
    """
    drv = src / "NOpenGLESDrv"
    gl = drv / "NOpenGLESDrv.cpp"
    patch(drv / "NOpenGLESDrvPrivate.h", "\tUF_Brightness,\n\tUF_Texture0,",
          "\tUF_Brightness,\n\tUF_Hdr,\n\tUF_Texture0,", "GL driver: UF_Hdr uniform")
    patch(gl, '"uMtx", "uBrightness", "uTexture0"', '"uMtx", "uBrightness", "uHdr", "uTexture0"',
          "GL driver: uHdr uniform name")
    patch(
        gl,
        "IMPLEMENT_CLASS(UNOpenGLESRenderDevice);\n",
        "IMPLEMENT_CLASS(UNOpenGLESRenderDevice);\n\n"
        "// [web] HDR look: strength, highlight boost, midtone lift, saturation.\n"
        "static FLOAT GWebHdr[4] = { 0.f, 0.f, 0.f, 0.f };\n"
        "static FLOAT GWebHdr2[4] = { 0.f, 0.f, 0.f, 0.f }; // [web] x = shadow detail\n"
        "static UBOOL GWebHdrBlended = false; // translucent/modulated pass: not graded\n",
        "GL driver: HDR look state",
    )
    patch(
        gl,
        "\t\tUniformsChanged[UF_Brightness] = true;\n\t}\n\n\tSetBlend( PF_Occlude );\n",
        "\t\tUniformsChanged[UF_Brightness] = true;\n\t}\n\n"
        "#ifdef __EMSCRIPTEN__\n"
        "\tfor( INT i = 0; i < 4; ++i )\n"
        "\t{\n"
        "\t\tconst FLOAT V = (FLOAT)EM_ASM_DOUBLE({\n"
        "\t\t\tvar h = Module.khgQuality && Module.khgQuality.hdr;\n"
        "\t\t\tif (!h || !h.on) return 0;\n"
        "\t\t\treturn +($0 == 0 ? h.strength : $0 == 1 ? h.peak : $0 == 2 ? h.mid : h.saturation) || 0;\n"
        "\t\t}, i );\n"
        "\t\tif( V != GWebHdr[i] ) { GWebHdr[i] = V; UniformsChanged[UF_Hdr] = true; }\n"
        "\t}\n"
        "\t{\n"
        "\t\tconst FLOAT V = (FLOAT)EM_ASM_DOUBLE({\n"
        "\t\t\tvar h = Module.khgQuality && Module.khgQuality.hdr;\n"
        "\t\t\treturn h ? (+h.shadow || 0) : 0;\n"
        "\t\t});\n"
        "\t\tif( V != GWebHdr2[0] ) { GWebHdr2[0] = V; UniformsChanged[UF_Hdr2] = true; }\n"
        "\t}\n"
        "#endif\n\n"
        "\tSetBlend( PF_Occlude );\n",
        "GL driver: read HDR settings each frame",
    )
    patch(
        gl,
        "\t\tPolyFlags &= ~PF_Masked;\n\n",
        "\t\tPolyFlags &= ~PF_Masked;\n\n"
        "\t// [web] blended passes are not graded by the HDR look.\n"
        "\tconst UBOOL HdrBlended = ( PolyFlags & (PF_Translucent|PF_Modulated) ) != 0;\n"
        "\tif( HdrBlended != GWebHdrBlended ) { GWebHdrBlended = HdrBlended; UniformsChanged[UF_Hdr] = true; UniformsChanged[UF_Hdr2] = true; }\n\n",
        "GL driver: no HDR grade on blended passes",
    )
    patch(
        gl,
        "\t\tUniformsChanged[UF_Brightness] = false;\n\t}\n",
        "\t\tUniformsChanged[UF_Brightness] = false;\n\t}\n\n"
        "\tif( UniformsChanged[UF_Hdr] )\n"
        "\t{\n"
        "\t\tif( ShaderInfo->Uniforms[UF_Hdr] >= 0 )\n"
        "\t\t{\n"
        "\t\t\tFlushTriangles();\n"
        "\t\t\tglUniform4f( ShaderInfo->Uniforms[UF_Hdr], GWebHdrBlended ? 0.f : GWebHdr[0], GWebHdr[1], GWebHdr[2], GWebHdr[3] );\n"
        "\t\t}\n"
        "\t\tUniformsChanged[UF_Hdr] = false;\n"
        "\t}\n",
        "GL driver: upload uHdr",
    )
    fs = drv / "FragmentShader.glsl.inc"
    patch(
        fs,
        "uniform lowp float uBrightness;\n",
        "uniform lowp float uBrightness;\n\n"
        "// [web] HDR look: x = strength, y = highlight boost, z = midtone lift, w = saturation\n"
        "#ifdef GL_FRAGMENT_PRECISION_HIGH\n#define HDRP highp\n#else\n#define HDRP mediump\n#endif\n"
        "uniform HDRP vec4 uHdr;\n",
        "fragment shader: uHdr",
    )
    patch(
        fs,
        "\tOut.rgb *= 0.5 + 1.5 * uBrightness;\n\n\tgl_FragColor = Out;\n",
        "\tOut.rgb *= 0.5 + 1.5 * uBrightness;\n\n"
        "\tif( uHdr.x > 0.0 )\n"
        "\t{\n"
        "\t\tHDRP vec3 C = max( vec3(Out.rgb), vec3(0.0) );\n"
        "\t\tHDRP float L = dot( C, vec3(0.2126, 0.7152, 0.0722) );\n"
        "\t\t// midtone lift (gamma < 1), then saturation around the new luma\n"
        "\t\tHDRP vec3 G = pow( C, vec3(1.0 - 0.35 * uHdr.z) );\n"
        "\t\tHDRP float LG = dot( G, vec3(0.2126, 0.7152, 0.0722) );\n"
        "\t\t// auto saturation: dull colours get more, vivid ones (HUD red) almost none;\n"
        "\t\t// weighted to midtones so near-black and near-white stay neutral\n"
        "\t\tHDRP float MX = max( G.r, max( G.g, G.b ) );\n"
        "\t\tHDRP float S = ( MX - min( G.r, min( G.g, G.b ) ) ) / max( MX, 1e-4 );\n"
        "\t\tHDRP float MW = smoothstep( 0.005, 0.06, LG ) * ( 1.0 - smoothstep( 0.75, 1.0, LG ) );\n"
        "\t\tHDRP float SA = 2.0 * uHdr.w * ( 1.0 - S ) * ( 1.0 - S ) * MW;\n"
        "\t\t// [web] floor at 85% of the lifted colour. Clamping at zero zeroed\n"
        "\t\t// the dim channel of coloured shadows (dark blue, deep red), which is\n"
        "\t\t// what crushed them to black; the floor keeps them readable.\n"
        "\t\tG = max( mix( vec3(LG), G, 1.0 + SA ), G * 0.85 );\n"
        "\t\t// highlight expansion, then a soft shoulder instead of clipping\n"
        "\t\tG *= 1.0 + uHdr.y * smoothstep( 0.55, 1.0, L );\n"
        "\t\tHDRP float M = max( G.r, max( G.g, G.b ) );\n"
        "\t\tconst HDRP float K = 0.8;\n"
        "\t\tif( M > K )\n"
        "\t\t\tG *= ( K + (1.0 - K) * (1.0 - exp( -(M - K) / (1.0 - K) )) ) / M;\n"
        "\t\tOut.rgb = mix( C, G, uHdr.x );\n"
        "\t}\n\n"
        "\tgl_FragColor = Out;\n",
        "fragment shader: HDR look grade",
    )

def patch_web_text_entry(src: Path) -> None:
    """[web] On-screen keyboard support for gamepads.

    * khg_web_input_char(c): type one character, exactly like SDL_TEXTINPUT
      (Engine->Key), so menus that read KeyType (player name, server
      address) get text from the shell's on-screen keyboard.
    * Every tick in a menu, report the active menu (myHUD.MainMenu): its
      class and the names of its bool properties that are true, through
      Module.khgMenuInfo(string), only when that changes. The shell uses it
      to know when a text field is being edited.
    """
    # [web] menu items as mouse buttons: report where each DrawText line lands
    # while a menu is up (the viewport installs the hook only then)
    patch(
        src / "Engine" / "Src" / "UnCanvas.cpp",
        "\t//debugf( \"DrawText: '%s' %i\", Text, CR );\n",
        "\t//debugf( \"DrawText: '%s' %i\", Text, CR );\n"
        "#ifdef __EMSCRIPTEN__\n"
        "\tif( GWebMenuTextHook && Style!=STY_None )\n"
        "\t{\n"
        "\t\tINT HX, HY;\n"
        "\t\tWrappedStrLen( Font, HX, HY, ClipX, Text );\n"
        "\t\tGWebMenuTextHook( Text, OrgX + ( bCenter ? CurX+(ClipX-HX)/2 : CurX ), OrgY + CurY, HX, HY );\n"
        "\t}\n"
        "#endif\n",
        "canvas: DrawText position hook (menu mouse)",
    )
    patch(
        src / "Engine" / "Src" / "UnCanvas.cpp",
        "void UCanvas::execDrawText( FFrame& Stack, BYTE*& Result )\n",
        "#ifdef __EMSCRIPTEN__\n"
        "// [web] set by the SDL viewport while a menu is up\n"
        "ENGINE_API void (*GWebMenuTextHook)( const char* Text, FLOAT X, FLOAT Y, FLOAT W, FLOAT H ) = NULL;\n"
        "#endif\n"
        "void UCanvas::execDrawText( FFrame& Stack, BYTE*& Result )\n",
        "canvas: DrawText hook pointer",
    )
    vp = src / "NSDLDrv" / "Src" / "NSDLViewport.cpp"
    # anchored on the section header after patch_web_input's block, so it
    # never changes text another patch checks for
    patch(
        vp,
        "\n"
        "/*-----------------------------------------------------------------------------\n"
        "\tUNSDLViewport implementation.\n",
        "\n"
        "#ifdef __EMSCRIPTEN__\n"
        "// [web] type one character (on-screen keyboard), like SDL_TEXTINPUT\n"
        "extern \"C\" EMSCRIPTEN_KEEPALIVE void khg_web_input_char( int Ch )\n"
        "{\n"
        "\t// (viewports live in the transient package; reach the engine via the level)\n"
        "\tAActor* A = GWebInputViewport ? GWebInputViewport->Actor : NULL;\n"
        "\tif( A && A->XLevel && A->XLevel->Engine && Ch > 0 && Ch < 128 )\n"
        "\t\tA->XLevel->Engine->Key( GWebInputViewport, (EInputKey)Ch );\n"
        "}\n"
        "\n"
        "// [web] object-valued property of a script object, by name\n"
        "static UObject* WebObjField( UObject* O, const char* Name )\n"
        "{\n"
        "\tif( !O )\n"
        "\t\treturn NULL;\n"
        "\tfor( TFieldIterator<UProperty> It(O->GetClass()); It; ++It )\n"
        "\t\tif( appStricmp( It->GetName(), Name )==0 && It->IsA( UObjectProperty::StaticClass ) )\n"
        "\t\t\treturn *(UObject**)( (BYTE*)O + It->Offset );\n"
        "\treturn NULL;\n"
        "}\n"
        "\n"
        "// [web] Menu items as mouse buttons. While a menu is up, Canvas.DrawText\n"
        "// reports every line it draws; lines whose text is one of the menu's\n"
        "// MenuList entries are that item's hit box (from the previous frame).\n"
        "extern ENGINE_API void (*GWebMenuTextHook)( const char*, FLOAT, FLOAT, FLOAT, FLOAT );\n"
        "struct FWebMenuText { char Text[64]; FLOAT X, Y, W, H; };\n"
        "static FWebMenuText GWebMenuText[2][64];\n"
        "static INT GWebMenuTextNum[2] = { 0, 0 };\n"
        "static INT GWebMenuTextCur = 0;\n"
        "static void WebMenuTextHook( const char* Text, FLOAT X, FLOAT Y, FLOAT W, FLOAT H )\n"
        "{\n"
        "\tINT& N = GWebMenuTextNum[GWebMenuTextCur];\n"
        "\tif( N >= 64 || !Text || !Text[0] )\n"
        "\t\treturn;\n"
        "\tFWebMenuText& T = GWebMenuText[GWebMenuTextCur][N++];\n"
        "\tappStrncpy( T.Text, Text, 64 );\n"
        "\tT.X = X; T.Y = Y; T.W = W; T.H = H;\n"
        "}\n"
        "// once per tick: what was drawn since the last tick becomes the hit list\n"
        "static void WebMenuTextFrame( UBOOL bMenu )\n"
        "{\n"
        "\tGWebMenuTextCur ^= 1;\n"
        "\tGWebMenuTextNum[GWebMenuTextCur] = 0;\n"
        "\tif( !bMenu )\n"
        "\t\tGWebMenuTextNum[GWebMenuTextCur ^ 1] = 0;\n"
        "\tGWebMenuTextHook = bMenu ? WebMenuTextHook : NULL;\n"
        "}\n"
        "static FLOAT GWebMenuMouse[6];\n"
        "// drawn text vs a MenuList entry: case, spaces and a trailing ':' ignored\n"
        "static UBOOL WebMenuSameText( const char* A, const char* B )\n"
        "{\n"
        "\tfor( ;; )\n"
        "\t{\n"
        "\t\twhile( *A == ' ' ) A++;\n"
        "\t\twhile( *B == ' ' ) B++;\n"
        "\t\tconst UBOOL EndA = !*A || ( *A == ':' && !A[1] );\n"
        "\t\tconst UBOOL EndB = !*B || ( *B == ':' && !B[1] );\n"
        "\t\tif( EndA || EndB )\n"
        "\t\t\treturn EndA && EndB;\n"
        "\t\tif( toupper( (unsigned char)*A ) != toupper( (unsigned char)*B ) )\n"
        "\t\t\treturn 0;\n"
        "\t\tA++; B++;\n"
        "\t}\n"
        "}\n"
        "static INT* WebIntField( UObject* O, const char* Name )\n"
        "{\n"
        "\tif( O )\n"
        "\t\tfor( TFieldIterator<UProperty> It(O->GetClass()); It; ++It )\n"
        "\t\t\tif( appStricmp( It->GetName(), Name )==0 && It->IsA( UIntProperty::StaticClass ) )\n"
        "\t\t\t\treturn (INT*)( (BYTE*)O + It->Offset );\n"
        "\treturn NULL;\n"
        "}\n"
        "// Menu item under a canvas-CSS-pixel position: >0 = that item (now\n"
        "// selected), 0 = over no item, -1 = this menu's items were not found on\n"
        "// screen (callers fall back to the old behaviour).\n"
        "static INT WebMenuItemAt( UViewport* Viewport, AActor* Actor, INT CssX, INT CssY )\n"
        "{\n"
        "\tUObject* Menu = Actor ? WebObjField( WebObjField( Actor, \"myHUD\" ), \"MainMenu\" ) : NULL;\n"
        "\tINT* Sel = WebIntField( Menu, \"Selection\" );\n"
        "\tINT* Len = WebIntField( Menu, \"MenuLength\" );\n"
        "\tUStringProperty* List = NULL;\n"
        "\tif( Menu )\n"
        "\t\tfor( TFieldIterator<UProperty> It(Menu->GetClass()); It; ++It )\n"
        "\t\t\tif( appStricmp( It->GetName(), \"MenuList\" )==0 && It->IsA( UStringProperty::StaticClass ) )\n"
        "\t\t\t\tList = (UStringProperty*)*It;\n"
        "\tif( !Sel || !Len || !List )\n"
        "\t\treturn -1;\n"
        "\t// SDL's mouse position is already in viewport pixels, like the canvas.\n"
        "\tconst FLOAT X = CssX, Y = CssY;\n"
        "\tconst INT CssW = Viewport->SizeX, CssH = Viewport->SizeY;\n"
        "\tGWebMenuMouse[0] = CssX; GWebMenuMouse[1] = CssY; GWebMenuMouse[2] = X; GWebMenuMouse[3] = Y;\n"
        "\tGWebMenuMouse[4] = CssW; GWebMenuMouse[5] = CssH;\n"
        "\tconst INT Last = GWebMenuTextCur ^ 1;\n"
        "\tINT Matched = 0;\n"
        "\tconst INT Count = Min( *Len, List->ArrayDim - 1 );\n"
        "\tfor( INT i = 1; i <= Count; i++ )\n"
        "\t{\n"
        "\t\tconst char* Item = (const char*)Menu + List->Offset + i * List->GetElementSize();\n"
        "\t\tif( !Item[0] )\n"
        "\t\t\tcontinue;\n"
        "\t\tfor( INT k = 0; k < GWebMenuTextNum[Last]; k++ )\n"
        "\t\t{\n"
        "\t\t\tconst FWebMenuText& T = GWebMenuText[Last][k];\n"
        "\t\t\tif( !WebMenuSameText( T.Text, Item ) )\n"
        "\t\t\t\tcontinue;\n"
        "\t\t\tMatched++;\n"
        "\t\t\t// the whole row is the button: the label plus any text drawn\n"
        "\t\t\t// beside it (a value such as the player name), with some slack\n"
        "\t\t\tFLOAT X0 = T.X, X1 = T.X + T.W;\n"
        "\t\t\tfor( INT j = 0; j < GWebMenuTextNum[Last]; j++ )\n"
        "\t\t\t{\n"
        "\t\t\t\tconst FWebMenuText& O = GWebMenuText[Last][j];\n"
        "\t\t\t\tif( Abs( O.Y - T.Y ) < T.H * 0.5f )\n"
        "\t\t\t\t\t{ X0 = Min( X0, O.X ); X1 = Max( X1, O.X + O.W ); }\n"
        "\t\t\t}\n"
        "\t\t\tconst FLOAT PadX = 8.f, PadY = T.H * 0.2f;\n"
        "\t\t\tif( X >= X0 - PadX && X <= X1 + PadX && Y >= T.Y - PadY && Y <= T.Y + T.H + PadY )\n"
        "\t\t\t{\n"
        "\t\t\t\t*Sel = i;\n"
        "\t\t\t\treturn i;\n"
        "\t\t\t}\n"
        "\t\t}\n"
        "\t}\n"
        "\treturn Matched ? 0 : -1;\n"
        "}\n"
        "\n"
        "// [web] debug: what the last menu frame drew (text @x,y wxh | ...)\n"
        "extern \"C\" EMSCRIPTEN_KEEPALIVE const char* khg_web_menu_text( void )\n"
        "{\n"
        "\tstatic char Buf[8192];\n"
        "\tappSprintf( Buf, \"mouse css %i,%i -> %i,%i (css %ix%i)|\", (INT)GWebMenuMouse[0], (INT)GWebMenuMouse[1], (INT)GWebMenuMouse[2], (INT)GWebMenuMouse[3], (INT)GWebMenuMouse[4], (INT)GWebMenuMouse[5] );\n"
        "\tconst INT Last = GWebMenuTextCur ^ 1;\n"
        "\tfor( INT k = 0; k < GWebMenuTextNum[Last]; k++ )\n"
        "\t{\n"
        "\t\tconst FWebMenuText& T = GWebMenuText[Last][k];\n"
        "\t\tchar Line[128];\n"
        "\t\tappSprintf( Line, \"%s @%i,%i %ix%i|\", T.Text, (INT)T.X, (INT)T.Y, (INT)T.W, (INT)T.H );\n"
        "\t\tif( appStrlen( Buf ) + appStrlen( Line ) < sizeof(Buf) - 1 )\n"
        "\t\t\tappStrcat( Buf, Line );\n"
        "\t}\n"
        "\treturn Buf;\n"
        "}\n"
        "#endif\n"
        "\n"
        "/*-----------------------------------------------------------------------------\n"
        "\tUNSDLViewport implementation.\n",
        "viewport: khg_web_input_char + WebObjField",
    )
    patch(
        vp,
        "\twhile( SDL_PollEvent( &Ev ) )\n",
        "#ifdef __EMSCRIPTEN__\n"
        "\t// [web] active menu class + its true bool properties, for the shell's\n"
        "\t// on-screen keyboard, then \" @<console state>\" (sent only when it changes)\n"
        "\tWebMenuTextFrame( bInMenu );\n"
        "\t{\n"
        "\t\tstatic FString GWebLastMenuInfo;\n"
        "\t\tFString Info;\n"
        "\t\tconst char* ConState = Frame && Frame->StateNode ? Frame->StateNode->GetName() : \"\";\n"
        "\t\tconst UBOOL bTyping = appStricmp( ConState, \"MenuTyping\" )==0;\n"
        "\t\tUObject* Menu = ( bInMenu || bTyping ) && Actor ? WebObjField( WebObjField( Actor, \"myHUD\" ), \"MainMenu\" ) : NULL;\n"
        "\t\tif( Menu )\n"
        "\t\t{\n"
        "\t\t\tInfo += Menu->GetClass()->GetName();\n"
        "\t\t\tfor( TFieldIterator<UProperty> It(Menu->GetClass()); It; ++It )\n"
        "\t\t\t\tif( It->IsA( UBoolProperty::StaticClass ) &&\n"
        "\t\t\t\t\t( *(DWORD*)( (BYTE*)Menu + It->Offset ) & ((UBoolProperty*)*It)->BitMask ) )\n"
        "\t\t\t\t{\n"
        "\t\t\t\t\tInfo += \" \";\n"
        "\t\t\t\t\tInfo += It->GetName();\n"
        "\t\t\t\t}\n"
        "\t\t\tInfo += \" @\";\n"
        "\t\t\tInfo += ConState;\n"
        "\t\t}\n"
        "\t\tif( Info != GWebLastMenuInfo )\n"
        "\t\t{\n"
        "\t\t\tGWebLastMenuInfo = Info;\n"
        "\t\t\tEM_ASM({ if( Module.khgMenuInfo ) Module.khgMenuInfo( UTF8ToString($0) ); }, *Info );\n"
        "\t\t}\n"
        "\t}\n"
        "#endif\n\n"
        "\twhile( SDL_PollEvent( &Ev ) )\n",
        "viewport: report active menu to the shell",
    )

if __name__ == "__main__":
    raise SystemExit(main())
