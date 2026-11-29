import argparse

from backend.api.onboarding import issue_setup_code


def main() -> None:
    parser = argparse.ArgumentParser(description="Issue a one-time initial setup code")
    parser.add_argument("--ttl-hours", type=int, default=1)
    args = parser.parse_args()
    if args.ttl_hours < 1 or args.ttl_hours > 168:
        parser.error("ttl-hours must be between 1 and 168")
    print(issue_setup_code(args.ttl_hours))


if __name__ == "__main__":
    main()
