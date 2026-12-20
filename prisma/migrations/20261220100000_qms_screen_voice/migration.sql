-- Spoken calls on the waiting-room screen: OFF, EN, SW or EN_SW. Off until the clinic admin chooses.
ALTER TABLE "clinics" ADD COLUMN "qmsScreenVoice" TEXT NOT NULL DEFAULT 'OFF';
