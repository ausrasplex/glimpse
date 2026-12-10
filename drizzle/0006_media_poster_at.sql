-- Where in the video the poster frame was taken, so it can follow the clip's trim and its URL changes when it does.
ALTER TABLE media ADD COLUMN poster_at real;
