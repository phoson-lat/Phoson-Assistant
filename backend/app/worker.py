"""Placeholder process for future background work; no queue is configured."""
import logging
import time

logging.basicConfig(level=logging.INFO)


def main() -> None:
    logging.info("Worker skeleton started; no jobs are currently processed")
    while True:
        time.sleep(60)


if __name__ == "__main__":
    main()
