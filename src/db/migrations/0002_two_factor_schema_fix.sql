-- Better Auth 1.7.32 twoFactor plugin columns (prevents SchemaMismatchError at runtime).
ALTER TABLE two_factor ADD COLUMN verified INTEGER DEFAULT 1;
ALTER TABLE two_factor ADD COLUMN failed_verification_count INTEGER DEFAULT 0;
ALTER TABLE two_factor ADD COLUMN locked_until INTEGER;
