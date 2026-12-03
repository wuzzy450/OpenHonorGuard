==============================================================================
 KHG RESTORED  v1.0
 Cut content restoration and rebalance for
 Star Trek: Klingon Honor Guard (1998), version 1.1
==============================================================================

 Author ....... MarkRitchie
 Made with .... Claude AI (Anthropic)
 Homepage ..... https://www.moddb.com/mods/khg-restored
 Release ...... October 2026
 Requires ..... Klingon Honor Guard 1.1 (tested on The Collection Chamber
                release, Glide via dgVoodoo 2.87.5)
 Modes ........ Single player, Co-op, Deathmatch, Team Play, Botmatch
 Files ........ One new package (KHGRestored.u). No original game file
                is replaced or modified.


------------------------------------------------------------------------------
 WHAT IT DOES
------------------------------------------------------------------------------

 RESTORED CONTENT
  * Chalnoth - the beast that was modelled and animated but never given AI.
    It now hunts and fights with its own melee attacks, death animation and
    corpse. In the campaign every 3rd RPBeast is replaced by a Chalnoth
    (M04A, M04B, M06B).
  * Hunter-Killer rockets and HF rockets - the two cut rocket ammo types.
    1 in 3 rocket cases in the campaign becomes an HK case, 1 in 3 an HF
    case (the HF case had no model; it uses the HK case with a glow).
    Also in multiplayer.
  * Hunter-Killer alt-fire, fixed - the seeker now actually flies (600-900
    units/s), only locks on enemies, never turns back on the shooter and
    re-acquires a target if it loses one.
  * Flash grenade alt-fire, fixed - it now blinds enemy AI too (the code for
    a blinded AI state existed but nothing ever triggered it).
  * Female taunt voice - 32 recorded lines that the game never used. Female
    players and bots now taunt in their own voice, in single player,
    multiplayer and botmatch.
  * Vac Suit player model - selectable in the multiplayer menu and in single
    player.
  * "Title" music track on the main menu (unused in the retail game).

 REBALANCE (all adjustable, see SETTINGS)
  * Single player uses the multiplayer movement speed (retail single player
    is 2/3 slower).
  * Explosions from enemies do half damage to the player (SP and Co-op);
    explosions do half damage to players in Deathmatch and Team Play.
  * Ammo and item pickups no longer explode when shot.
  * Turrets: pause between bursts, slower shots, no target leading, narrower
    vision. Still dangerous, no longer instant death.
  * Weapons: Bat'leth throw 100 -> 60, Spin Claw 80 -> 50,
    Sith Har alt 125 -> 75, Disruptor Rifle 5 -> 8.


------------------------------------------------------------------------------
 INSTALL
------------------------------------------------------------------------------

 1. Close the game.
 2. Extract this archive into the game folder, the one that contains the
    "System", "Maps" and "Music" folders. Allow merging into "System".
 3. Run System\KHGRestored-Install.bat.
    It backs up Khg.ini, then edits only the lines the mod needs.
    It asks whether you also want the optional tweaks (see below).
 4. Start a NEW single player game, or host a new multiplayer match.

 Manual install (if you prefer not to run the script):
   Copy KHGRestored.u and KHGRestored.int into System, then edit
   System\Khg.ini:

   [Engine.Engine]
   DefaultGame=KHGRestored.RestoredSinglePlayer
   DefaultServerGame=KHGRestored.RestoredDeathMatch

   [Engine.GameEngine]
   ServerPackages[3]=KHGRestored      (any empty ServerPackages slot)

   [Klingons.KlingonMenuServer]
   GameType=KHGRestored.RestoredDeathMatch
   Games[0]=KHGRestored.RestoredDeathMatch
   Games[1]=KHGRestored.RestoredTeamGame
   Games[2]=KHGRestored.RestoredCoopGame

   [Klingons.KlingonMenuMesh]
   NumPlayerClasses=3

   [Klingons.KlingonMenuSinglePlayer]
   NumPlayerClasses=3
   SinglePlayerMesh[2]=1

 Multiplayer: every player needs KHG Restored installed. The server sends
 KHGRestored.u to clients that lack it (ServerPackages).

 Saves: single player saves made with KHG Restored need it to load.


------------------------------------------------------------------------------
 OPTIONAL TWEAKS (offered by the installer)
------------------------------------------------------------------------------

  [Engine.GameEngine]            CacheSizeMegs=64      (was 4)
  [Galaxy.GalaxyAudioSubsystem]  OutputRate=44100Hz    (was 22050Hz)
  [Engine.Input]                 L=ToggleLevelStats
                                 K=SayDieWithHonor
                                 J=SayIAmTheHand
                                 U=SayBeImpressed
                                 B=SayShouldveDucked
  [Klingons.KlingonBotInfo]      16 named bots (Kurn, Grilka, Koloth,
                                 K'Ehleyr, Kor, Valkris, Kang, Martok, ...)
                                 including Vac Suit bots.

 Tip: do not bind SwitchView to a key; it causes heavy weapon sway.


------------------------------------------------------------------------------
 SETTINGS  (System\Khg.ini, edit with the game closed)
------------------------------------------------------------------------------

 [KHGRestored.KHGRestoreHelper]
  BatlethThrowDamage=60       Bat'leth alt-fire (retail 100)
  SpinClawDamage=50           Spin Claw (retail 80)
  SithHarAltDamage=75         Sith Har alt-fire (retail 125)
  RifleDamage=8               Disruptor Rifle primary (retail 5)
  ParticleCannonCap=0         Max Particle Cannon damage, 0 = no cap
  bSinglePlayerSlowWalk=False True = retail single player speed
  bAmmoCanExplode=False       True = pickups explode when shot (retail)
  TurretPause=1.0             Seconds between turret bursts (retail 0)
  TurretRefireRate=0.3        Turret refire chance (retail 0.7)
  TurretShotSpeed=800         Turret projectile speed
  TurretVision=0.0            Turret peripheral vision (retail -0.5 = wider)
  bTurretLeadTarget=False     True = turrets aim ahead of you (retail)

 [KHGRestored.ChalnothBeast]
  StartHealth=150             Chalnoth health
  ModelDrop=20                Lowers the model to touch the ground
  CorpseDrop=32               Same, for the corpse
  CollRadius=34               Collision radius
  CollHeight=44               Collision height

 [KHGRestored.RestoredSinglePlayer] and [KHGRestored.RestoredCoopGame]
  EnemyExplosionScale=0.5     Damage multiplier for enemy explosions on
                              players (1.0 = retail)

 [KHGRestored.RestoredDeathMatch] and [KHGRestored.RestoredTeamGame]
  ExplosionScale=0.5          Damage multiplier for explosions on players
                              (1.0 = retail)


------------------------------------------------------------------------------
 UNINSTALL
------------------------------------------------------------------------------

 Run System\KHGRestored-Uninstall.bat. It backs up Khg.ini, restores the
 original game types and menus, removes the KHGRestored settings and deletes
 KHGRestored.u and KHGRestored.int. Key binds, bot names, cache and audio
 settings are left as they are. You can then delete the KHGRestored folder
 and the three KHGRestored-* files in System.

 Every run of the installer or uninstaller leaves a copy of your previous
 Khg.ini as System\Khg.ini.KHGRestored-backup-<date>.


------------------------------------------------------------------------------
 CHEATS AND HIDDEN COMMANDS (console: ~ key)
------------------------------------------------------------------------------

  summon KHGRestored.ChalnothBeast    spawn a Chalnoth
  summon Klingons.HKRocketCase        spawn HK rockets
  SpawnWingman                        a friendly Klingon follows you
  SpawnKahless                        a vision of Kahless (also a hidden 1% roll
                                      every 5 minutes in single player)
  ToggleLevelStats                    kills, secrets and time for the level
  BehindCam / OverheadCam / PlayerCam alternate cameras
  god, fly, ghost, walk, allammo, slomo, killpawns   standard Unreal cheats
                                      (standalone games only)

 The full command list, all cut content and the game's internal numbers are
 in KHGRestored\RESEARCH-NOTES.md.


------------------------------------------------------------------------------
 KNOWN ISSUES
------------------------------------------------------------------------------

  * In space, mag boots can get you stuck on slopes (retail behaviour).
    Toggle the boots off and on.
  * Manual reload can be repeated even with a full clip (retail, harmless).
  * The game runs too fast in windowed mode (engine timing). Play
    fullscreen.


------------------------------------------------------------------------------
 FOR MODDERS
------------------------------------------------------------------------------

 Full UnrealScript source is in KHGRestored\Source, with HOW-TO-COMPILE.txt
 for rebuilding the package in UnrealEd 1 (build 219), and
 RESEARCH-NOTES.md documents the engine, the hidden content and the
 compiler quirks found while making this mod. Use, change and
 redistribute the code freely; please credit KHG Restored.


------------------------------------------------------------------------------
 CREDITS
------------------------------------------------------------------------------

  * MicroProse - Star Trek: Klingon Honor Guard
  * The Collection Chamber - the patched, ready-to-play release
  * Dege - dgVoodoo 2
  * Concept, testing and direction: MarkRitchie
  * Reverse engineering, research, UnrealScript code, installer and
    documentation: written with Claude AI (Anthropic), under
    MarkRitchie's direction and tested in-game by him

 Star Trek and related marks are trademarks of CBS Studios Inc. This is a
 free, unofficial fan modification. It contains no original game files.
