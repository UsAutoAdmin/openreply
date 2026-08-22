-- ZIP campaign mode: match any US ZIP in a comment and resolve the DM's
-- primary link per commenter through an external API.
ALTER TABLE "Automation" ADD COLUMN "zipMatch" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Automation" ADD COLUMN "dynamicLinkApiUrl" TEXT;
ALTER TABLE "Automation" ADD COLUMN "noYardMessage" TEXT;
