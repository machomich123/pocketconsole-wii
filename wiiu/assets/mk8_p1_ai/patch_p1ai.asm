[MK8_P1_AI_V81]
moduleMatches = rpx

; 1) Force KartDirector::CalcAI to run for Player 1
0x02191420 = nop

; 2) In KartUnit::calcInput (0x021c0bec & 0x021c0c3c):
;    lbz r11, 0x67(r31); cmpwi r11, 0; beq skip_ai
;    Nopping both beq branches makes Player 1 read AIController (r31+0x0c)
;    in-race without touching title/menu KartInfo init!
0x021c0bf4 = nop
0x021c0c44 = nop
