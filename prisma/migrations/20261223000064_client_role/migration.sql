-- AlterEnum: in a migration of its own, since a new value cannot be used in the transaction that adds it
ALTER TYPE "Role" ADD VALUE 'CLIENT';
