[MK8_P1_AI_V81]
moduleMatches = rpx

; Redirect resetAI (0x021c361c) -> changeToCPU (0x021c2cb0)
; Runs MK8's exact finish-line AI handoff on Player 1 cleanly in-race!
0x021c361c = b 0x021c2cb0
